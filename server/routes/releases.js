// Zero-downtime releases.
//
//   /var/www/shop                  → symlink to .shop.serverly/current (static)
//   /var/www/.shop.serverly/
//       repo.git/                  bare repository (fetched on every deploy)
//       releases/20261202-143000/  one Git worktree per release
//       shared/.env, shared/storage/  survive every deploy, linked into releases
//       meta/<release>             branch/ref each release was built from
//       current → releases/…       switched atomically to go live
//       .previous                  the release we switched away from
//
// Nginx, PM2, cron and Supervisor keep pointing at /var/www/shop, so nothing
// else needs changing. Builds happen in a new folder while the old release keeps
// serving; going live is a single atomic rename; a failed health check
// switches straight back.
import { Router } from 'express';
import path from 'node:path';
import { canBeRoot, connInfo, exec, q, runAs, runRoot } from '../ssh/manager.js';
import { getDeploy, saveReleaseSettings } from '../storage/deploys.js';

const router = Router({ mergeParams: true });
const P = path.posix;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}
const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) err.status = 400;
    next(err);
  }
};
function absPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0') || p === '/') throw new HttpError(400, 'Invalid folder');
  return P.normalize(p).replace(/(.)\/+$/, '$1');
}
const USER_RE = /^[a-z_][a-z0-9_.-]*\$?$/i;
const GIT = 'git -c safe.directory=*';

export const baseOf = (app) => P.join(P.dirname(app), `.${P.basename(app)}.serverly`);
export const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
// Unique release name: time (sortable) + a short random suffix, so a manual and an automatic
// deploy in the same second can never collide.
export const releaseName = () => `${stamp()}-${Math.random().toString(36).slice(2, 5)}`;

export const DEFAULT_SHARED = { laravel: ['.env', 'storage'], node: ['.env'] };
export const DEFAULTS = { keep: 5 };

function cleanShared(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const raw of list) {
    const p = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    if (p.includes('..') || !/^[\w.@/-]{1,200}$/.test(p) || p === '.git' || p.startsWith('.git/')) throw new HttpError(400, `Invalid shared path: ${raw}`);
    out.push(p);
  }
  return [...new Set(out)];
}

export function settingsOf(serverId, kind, key) {
  const r = getDeploy(serverId, kind, key)?.releases || {};
  return {
    keep: Math.max(2, Math.min(20, Number(r.keep) || DEFAULTS.keep)),
    shared: r.shared || DEFAULT_SHARED[kind] || ['.env'],
    health: r.health || null, // { url, host, expect: 'ok' | 'success' }
  };
}

// Is the app using releases? Returns the layout when it is.
export async function releaseState(id, app) {
  const base = baseOf(app);
  const SEP = '@@@';
  const { stdout } = await exec(id, [
    `if [ -L ${q(app)} ] && [ "$(readlink ${q(app)})" = ${q(`${base}/current`)} ] && [ -d ${q(`${base}/repo.git`)} ]; then echo ENABLED; fi`,
    `echo ${SEP}`,
    `cd ${q(`${base}/releases`)} 2>/dev/null && for r in *; do [ -d "$r" ] || continue; printf '%s\\x1f%s\\x1f%s\\x1f%s\\n' "$r" "$(${GIT} -C "$r" log -1 --format='%h%x1f%s%x1f%ct' 2>/dev/null)" "$(cat ../meta/"$r" 2>/dev/null | tr '\\n' ' ')" "$([ -e ../meta/"$r".live ] && echo live)"; done`,
    `echo ${SEP}`,
    `basename "$(readlink ${q(`${base}/current`)} 2>/dev/null)" 2>/dev/null`,
    `echo ${SEP}`,
    `basename "$(cat ${q(`${base}/.previous`)} 2>/dev/null)" 2>/dev/null`,
    `echo ${SEP}`,
    `du -sh ${q(`${base}/releases`)} 2>/dev/null | cut -f1`,
    'true',
  ].join('\n'));
  const [flag, list, current, previous, size] = stdout.split(SEP).map((s) => s.trim());
  if (flag !== 'ENABLED') return { enabled: false, base };
  const releases = list.split('\n').filter(Boolean).map((l) => {
    const [name, short, subject, ts, meta, live] = l.split('\x1f');
    const branch = (meta || '').match(/branch=(\S+)/)?.[1] || null;
    const ref = (meta || '').match(/ref=(\S+)/)?.[1] || null;
    return { name, short: short || null, subject: subject || null, time: Number(ts) || null, branch, ref, current: name === current, previous: name === previous, wentLive: live === 'live' || name === current };
  }).sort((a, b) => b.name.localeCompare(a.name));
  return { enabled: true, base, current, previous: previous || null, releases, size: size || null };
}

// ---------- building blocks for pipelines (all commands run with cwd = base) ----------
// Atomic: write the new link next to the old one, then rename over it.
const switchTo = (release) => `readlink current > .previous 2>/dev/null; ln -sfn ${q(`releases/${release}`)} current.new && mv -Tf current.new current && mkdir -p meta && touch ${q(`meta/${release}.live`)} && echo "→ live: ${release}"`;

function healthScript({ health, kind, name, rollbackCmds }) {
  const lines = ['ok=1'];
  if (health?.url) {
    const host = health.host ? `-H ${q(`Host: ${health.host}`)} ` : '';
    const good = health.expect === 'success' ? '2*|3*' : '[1-4]*';
    lines.push(
      'ok=0; i=0',
      'while [ $i -lt 10 ]; do',
      '  i=$((i+1))',
      `  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 ${host}${q(health.url)} 2>/dev/null || wget -q -S -O /dev/null ${q(health.url)} 2>&1 | awk '/HTTP\\//{c=$2} END{print c}')`,
      '  [ -z "$code" ] && code=000',
      `  echo "Check $i: HTTP $code (${health.url})"`,
      `  case "$code" in 000) ;; ${good}) ok=1; break ;; esac`,
      '  sleep 3',
      'done',
    );
  }
  if (kind === 'node' && name) {
    // PM2 must stay online and not restart-loop for ~8 seconds.
    const probe = `pm2 jlist 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const a=JSON.parse(d.slice(d.indexOf("[")));const x=a.filter(p=>p.name===process.argv[1]);console.log(x.length&&x.every(p=>p.pm2_env.status==="online")?x.reduce((s,p)=>s+p.pm2_env.restart_time,0):"down")}catch{console.log("down")}})' ${q(name)}`;
    lines.push(
      `r1=$(${probe})`,
      'sleep 8',
      `r2=$(${probe})`,
      'echo "PM2: before=$r1 after=$r2 (restart counter)"',
      'if [ "$r2" = down ] || [ "$r1" != "$r2" ]; then echo "PM2 reports the app is down or crash-looping"; ok=0; fi',
    );
  }
  lines.push(
    'if [ "$ok" != 1 ]; then',
    '  echo "✖ Health check failed — switching back to the previous release"',
    '  P=$(cat .previous 2>/dev/null)',
    `  if [ -n "$P" ]; then ln -sfn "$P" current.new && mv -Tf current.new current && echo "→ live again: $(basename "$P")"; ${rollbackCmds || 'true'}; fi`,
    '  exit 1',
    'fi',
    'echo "✔ Healthy"',
  );
  return lines.join('\n');
}

export const RELOAD_RE = /pm2 (reload|restart|startOrReload)|queue:restart|horizon:terminate|systemctl (reload|restart)/;
const DOWN_UP_RE = /artisan (down|up)\b/;
export const GIT_STEP_RE = /^git (pull|fetch|checkout|merge)\b/;
export const INSTALL_RE = /^(npm (ci|install)|yarn( install)?|pnpm (i|install)|bun install|composer install)( [^&|;]*)?$/;
const FPM_RELOAD = "for u in $(systemctl list-units --type=service --state=active --no-legend --plain 'php*-fpm*' | awk '{print $1}'); do systemctl reload \"$u\" && echo \"reloaded $u\"; done; true";

/**
 * Build the zero-downtime pipeline from the app's normal steps.
 * Returns steps to run with cwd = base, plus display info for skipped ones.
 */
export function releasePipeline({ app, base, kind, name, target, steps, flags, settings, canRoot, release }) {
  const R = `releases/${release}`;
  const out = [];
  const skipped = [];
  const shared = settings.shared;

  out.push({
    label: `Create release ${release} (${target.branch || 'pinned'} → ${target.short})`,
    command: [
      'set -e',
      // throw away releases from earlier failed attempts that never went live
      'CUR=$(basename "$(readlink current)")',
      'for r in releases/*; do n=$(basename "$r"); if [ "$n" \\> "$CUR" ] && [ ! -e "meta/$n.live" ]; then echo "removing unfinished release $n"; git --git-dir=repo.git worktree remove --force "$r" 2>/dev/null || rm -rf "$r"; fi; done',
      'git --git-dir=repo.git worktree prune',
      'git --git-dir=repo.git fetch origin --prune --tags',
      `git --git-dir=repo.git worktree add --detach ${q(R)} ${target.hash}`,
      `mkdir -p meta && printf 'branch=%s\\nref=%s\\n' ${q(target.branch || '-')} ${q(target.type === 'commit' ? target.ref : 'latest')} > ${q(`meta/${release}`)}`,
      ...shared.map((p) => `rm -rf ${q(`${R}/${p}`)} && mkdir -p ${q(P.dirname(`${R}/${p}`))} && ln -sfn ${q(`${base}/shared/${p}`)} ${q(`${R}/${p}`)} && echo "linked shared ${p}"`),
    ].join('\n'),
  });

  const post = [];
  for (const s of steps) {
    if (!s.enabled) continue;
    const c = s.command.trim();
    if (GIT_STEP_RE.test(c)) continue; // replaced by "Create release"
    if (DOWN_UP_RE.test(c)) { skipped.push({ label: s.label, reason: 'Not needed — releases switch instantly' }); continue; }
    if (RELOAD_RE.test(c)) { post.push(s); continue; }
    const install = s.when !== 'always' && (s.when === 'deps' || INSTALL_RE.test(c));
    if (install && flags.runtime) {
      // Auto-deploy script: decide at run time whether dependencies changed.
      const php = /^composer/.test(c);
      const dir = php ? 'vendor' : 'node_modules';
      out.push({
        label: s.label,
        command: `if [ "${php ? '__PHPDEPS__' : '__JSDEPS__'}" = 1 ] || [ ! -d current/${dir} ]; then cd ${q(R)} && ${c}; else cp -al current/${dir} ${q(`${R}/${dir}`)} 2>/dev/null || cp -a current/${dir} ${q(`${R}/${dir}`)}; echo "no dependency changes — reused ${dir}"; fi`,
      });
      continue;
    }
    if (install) {
      const php = /^composer/.test(c);
      const changed = php ? flags.phpDeps : flags.jsDeps;
      if (!changed) {
        const dir = php ? 'vendor' : 'node_modules';
        out.push({
          label: `Reuse ${dir} from the live release`,
          command: `if [ -d current/${dir} ]; then cp -al current/${dir} ${q(`${R}/${dir}`)} 2>/dev/null || cp -a current/${dir} ${q(`${R}/${dir}`)}; echo "reused ${dir}"; else cd ${q(R)} && ${c}; fi`,
        });
        skipped.push({ label: s.label, reason: `No dependency changes — reused ${dir}` });
        continue;
      }
    }
    out.push({ label: s.label, command: `cd ${q(R)} && ${c}` });
  }

  out.push({ label: 'Go live (switch to the new release)', command: switchTo(release) });
  for (const s of post) out.push({ label: s.label, command: `cd ${q(R)} && ${s.command.trim()}` });
  const rollbackCmds = post.map((s) => `(cd current && ${s.command.trim()})`).join('; ');
  if (kind === 'laravel' && canRoot) out.push({ label: 'Reload PHP-FPM', command: FPM_RELOAD, root: true });
  if (settings.health?.url || kind === 'node') {
    out.push({ label: settings.health?.url ? 'Health check (rolls back automatically if it fails)' : 'Check the app stays up (rolls back if not)', command: healthScript({ health: settings.health, kind, name, rollbackCmds }) });
  }
  out.push({
    label: `Clean up old releases (keep ${settings.keep})`,
    command: `cd releases && ls -1 | sort | head -n -${settings.keep} | while read r; do [ "$r" = "$(basename "$(readlink ../current)")" ] && continue; [ "releases/$r" = "$(cat ../.previous 2>/dev/null)" ] && continue; git --git-dir=../repo.git worktree remove --force "$r" 2>/dev/null || rm -rf "$r"; echo "removed $r"; done; git --git-dir=../repo.git worktree prune; true`,
  });
  return { steps: out, skipped, cwd: base, app };
}

// ---------- routes ----------
function appKey(src) {
  const kind = String(src.kind || '');
  const key = String(src.key || '');
  if (!['node', 'laravel'].includes(kind) || !key) throw new HttpError(400, 'Invalid app');
  return [kind, key];
}

router.get('/releases/status', wrap(async (req, res) => {
  const app = absPath(req.query.path);
  const [kind, key] = appKey(req.query);
  const state = await releaseState(req.params.id, app);
  res.json({ ...state, settings: settingsOf(req.params.id, kind, key), canRoot: canBeRoot(req.params.id) });
}));

router.put('/releases/settings', wrap(async (req, res) => {
  const [kind, key] = appKey(req.body || {});
  const b = req.body || {};
  const patch = {};
  if (b.keep != null) patch.keep = Math.max(2, Math.min(20, Number(b.keep) || DEFAULTS.keep));
  if (b.shared != null) patch.shared = cleanShared(b.shared);
  if (b.health !== undefined) {
    if (!b.health || !b.health.url) patch.health = null;
    else {
      const url = String(b.health.url).trim();
      if (!/^https?:\/\/[\w.:@[\]-]+(\/[\w./?=&%~:+@-]*)?$/.test(url)) throw new HttpError(400, 'Health check URL must look like http://127.0.0.1:3000/ or http://127.0.0.1/up');
      const host = String(b.health.host || '').trim();
      if (host && !/^[\w.-]{1,253}$/.test(host)) throw new HttpError(400, 'Invalid Host header');
      patch.health = { url, host: host || null, expect: b.health.expect === 'success' ? 'success' : 'ok' };
    }
  }
  res.json(saveReleaseSettings(req.params.id, kind, key, patch));
}));

// The one-time conversion, as steps you can watch.
router.post('/releases/enable-plan', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const app = absPath(b.path);
  const [kind, key] = appKey(b);
  const owner = String(b.runAs || connInfo(id)?.user || '');
  if (!USER_RE.test(owner)) throw new HttpError(400, 'Invalid owner');
  const base = baseOf(app);
  const settings = settingsOf(id, kind, key);
  const shared = b.shared ? cleanShared(b.shared) : settings.shared;
  if (b.shared) saveReleaseSettings(id, kind, key, { shared });

  const check = await exec(id, [
    `[ -L ${q(app)} ] && echo SYMLINK`,
    `[ -d ${q(`${app}/.git`)} ] || echo NOGIT`,
    `[ -e ${q(base)} ] && [ -n "$(ls -A ${q(base)} 2>/dev/null)" ] && echo BASEEXISTS`,
    `[ -w ${q(P.dirname(app))} ] && echo PARENTWRITABLE`,
    `git -c safe.directory=* -C ${q(app)} remote get-url origin >/dev/null 2>&1 || echo NOREMOTE`,
    `git -c safe.directory=* -C ${q(app)} status --porcelain -uno 2>/dev/null | head -1 | grep -q . && echo DIRTY`,
    'true',
  ].join('; '));
  const flags = new Set(check.stdout.split('\n').map((s) => s.trim()));
  if (flags.has('SYMLINK')) throw new HttpError(409, `${app} is already a link — zero-downtime releases may already be on.`);
  if (flags.has('NOGIT')) throw new HttpError(400, 'This app isn’t a Git checkout. Connect it to a Git repository first (Deployments → Connect a Git repo).');
  if (flags.has('NOREMOTE')) throw new HttpError(400, 'The Git checkout has no “origin” remote to deploy from.');
  if (flags.has('BASEEXISTS')) throw new HttpError(409, `${base} already exists. Remove or rename it first.`);
  if (flags.has('DIRTY')) throw new HttpError(409, 'Some tracked files were edited directly on the server. Commit or undo those changes first so the first release matches Git.');
  const needRoot = !flags.has('PARENTWRITABLE') || owner !== connInfo(id)?.user;
  if (needRoot && !canBeRoot(id)) throw new HttpError(403, 'Setting this up needs root (to create the release folder next to the app). Add your sudo password in the server settings.');

  const release = `${stamp()}-initial`;
  const R = `${base}/releases/${release}`;
  const asRootOrOwner = (s) => (needRoot ? { ...s, root: true } : s);
  const steps = [
    asRootOrOwner({
      label: 'Create the release folder',
      command: `mkdir -p ${q(`${base}/releases`)} ${q(`${base}/shared`)} ${q(`${base}/meta`)}${needRoot ? ` && chown -R ${q(owner)}: ${q(base)}` : ''} && echo "created ${base}"`,
    }),
    {
      label: 'Set up the release repository',
      command: [
        'set -e',
        `git clone --bare -q ${q(app)} ${q(`${base}/repo.git`)}`,
        `cd ${q(`${base}/repo.git`)}`,
        `git remote set-url origin "$(git -c safe.directory=* -C ${q(app)} remote get-url origin)"`,
        `S=$(git -c safe.directory=* -C ${q(app)} config core.sshCommand || true); [ -n "$S" ] && git config core.sshCommand "$S" || true`,
        "git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'",
        'git fetch -q origin --prune --tags',
        `printf 'branch=%s\\nref=latest\\n' "$(git -c safe.directory=* -C ${q(app)} rev-parse --abbrev-ref HEAD)" > ${q(`${base}/meta/${release}`)}`,
        `touch ${q(`${base}/meta/${release}.live`)}`,
        'echo "repository ready"',
      ].join('\n'),
    },
    asRootOrOwner({
      label: 'Make the current code the first release (instant)',
      command: `mv ${q(app)} ${q(R)} && ln -sfn ${q(`releases/${release}`)} ${q(`${base}/current`)} && ln -sfn ${q(`${base}/current`)} ${q(app)}${needRoot ? ` && chown -h ${q(owner)}: ${q(`${base}/current`)} ${q(app)}` : ''} && echo "${app} → ${base}/current → ${release}"`,
    }),
    {
      label: 'Move shared files out of the release',
      command: shared.length ? shared.map((p) => [
        `if [ -e ${q(`${R}/${p}`)} ] && [ ! -L ${q(`${R}/${p}`)} ]; then mkdir -p ${q(P.dirname(`${base}/shared/${p}`))} && mv ${q(`${R}/${p}`)} ${q(`${base}/shared/${p}`)}; fi`,
        `if [ -e ${q(`${base}/shared/${p}`)} ]; then ln -sfn ${q(`${base}/shared/${p}`)} ${q(`${R}/${p}`)} && echo "shared: ${p}"; else echo "skipped ${p} (doesn’t exist yet)"; fi`,
      ].join('\n')).join('\n') : 'echo "nothing to share"',
    },
  ];
  if (kind === 'laravel' && canBeRoot(id)) steps.push({ label: 'Reload PHP-FPM', command: FPM_RELOAD, root: true });
  res.json({ cwd: '/', runAs: owner, base, release, steps });
}));

// Turn it off again: the live release becomes a normal folder at the app path.
router.post('/releases/disable-plan', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const app = absPath(b.path);
  const [kind, key] = appKey(b);
  const state = await releaseState(id, app);
  if (!state.enabled) throw new HttpError(400, 'Zero-downtime releases aren’t on for this app');
  const owner = String(b.runAs || connInfo(id)?.user || '');
  const base = state.base;
  const shared = settingsOf(id, kind, key).shared;
  const needRoot = (await exec(id, `[ -w ${q(P.dirname(app))} ] && echo yes; true`)).stdout.trim() !== 'yes';
  if (needRoot && !canBeRoot(id)) throw new HttpError(403, 'This needs root. Add your sudo password in the server settings.');
  const keepName = `${base}.off-${stamp()}`;
  const R = `${base}/releases/${state.current}`;
  const steps = [
    {
      label: 'Make the live release a normal Git checkout again',
      command: [
        'set -e',
        `cd ${q(R)}`,
        'H=$(git -c safe.directory=* rev-parse HEAD)',
        // a release worktree has a .git *file*; give it a full repository of its own
        `if [ -f .git ]; then rm .git && git clone -q --no-checkout ${q(`${base}/repo.git`)} .git-tmp && mv .git-tmp/.git .git && rm -rf .git-tmp && git reset -q "$H" && git remote set-url origin "$(git --git-dir=${q(`${base}/repo.git`)} remote get-url origin)" && S=$(git --git-dir=${q(`${base}/repo.git`)} config core.sshCommand || true) && { [ -z "$S" ] || git config core.sshCommand "$S"; }; fi`,
        ...shared.map((p) => `if [ -L ${q(p)} ]; then rm ${q(p)} && mv ${q(`${base}/shared/${p}`)} ${q(p)} && echo "moved back: ${p}"; fi`),
        'echo "now at $(git log -1 --format=\'%h %s\')"',
      ].join('\n'),
    },
    {
      label: 'Put it back at the app path',
      command: `rm ${q(app)} && mv ${q(R)} ${q(app)} && mv ${q(base)} ${q(keepName)} && echo "${app} is a normal folder again. Old releases kept in ${keepName} — delete it when you’re sure."`,
      ...(needRoot ? { root: true } : {}),
    },
  ];
  res.json({ cwd: '/', runAs: owner, steps });
}));

// Instant rollback (or forward) to any kept release.
router.post('/releases/activate-plan', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const app = absPath(b.path);
  const [kind, key] = appKey(b);
  const release = String(b.release || '');
  if (!/^[\w.-]+$/.test(release)) throw new HttpError(400, 'Invalid release');
  const state = await releaseState(id, app);
  if (!state.enabled) throw new HttpError(400, 'Zero-downtime releases aren’t on for this app');
  const target = state.releases.find((r) => r.name === release);
  if (!target) throw new HttpError(404, 'Release not found');
  if (target.current) throw new HttpError(400, 'That release is already live');
  if (!target.wentLive) throw new HttpError(400, 'That release never went live (its build didn’t finish), so it isn’t safe to switch to.');
  const settings = settingsOf(id, kind, key);
  const saved = getDeploy(id, kind, key);
  const post = (saved?.steps || []).filter((s) => s.enabled && RELOAD_RE.test(s.command));
  const steps = [{ label: `Switch to ${release}${target.short ? ` (${target.short})` : ''}`, command: switchTo(release) }];
  for (const s of post) steps.push({ label: s.label, command: `cd current && ${s.command.trim()}` });
  if (kind === 'laravel' && canBeRoot(id)) steps.push({ label: 'Reload PHP-FPM', command: FPM_RELOAD, root: true });
  if (settings.health?.url || kind === 'node') {
    steps.push({ label: 'Health check (switches back if it fails)', command: healthScript({ health: settings.health, kind, name: kind === 'node' ? key : null, rollbackCmds: post.map((s) => `(cd current && ${s.command.trim()})`).join('; ') }) });
  }
  res.json({ cwd: state.base, runAs: b.runAs || null, steps, target });
}));

export default router;
