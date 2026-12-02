// Smarter deploys: git preview (what's incoming), a deploy plan that picks
// the target (latest / branch / commit) and skips dependency installs when
// nothing relevant changed, deploy history, an overview of every app, and
// the "connect a Git repo" wizard (per-repo SSH deploy keys).
import { Router } from 'express';
import path from 'node:path';
import { canBeRoot, connInfo, exec, q, run, runAs, runRoot } from '../ssh/manager.js';
import { vault } from '../storage/vault.js';
import { getDeploy } from '../storage/deploys.js';
import { getHistory, listHistory } from '../storage/history.js';
import { listApps } from './node.js';
import { releaseName, releasePipeline, releaseState, settingsOf } from './releases.js';
import { syncAutoRuns } from './autodeploy.js';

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
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) throw new HttpError(400, 'Invalid folder');
  return P.normalize(p).replace(/(.)\/+$/, '$1');
}
const USER_RE = /^[a-z_][a-z0-9_.-]*\$?$/i;
const REF_RE = /^[\w./@^~-]{1,200}$/;
const userOf = (req, v) => {
  const u = String(v || '') || connInfo(req.params.id)?.user;
  if (!USER_RE.test(u)) throw new HttpError(400, 'Invalid user');
  return u;
};
// Read-only git commands may run against repos owned by another user.
const GIT = 'git -c safe.directory=* -c core.quotepath=off';
const US = '\x1f'; // field separator in git --format output

// ---------- git status & preview ----------
async function gitInfo(id, dir, owner) {
  const SEP = '@@@';
  const { stdout } = await runAs(id, owner, [
    `cd ${q(dir)} 2>/dev/null || { echo NODIR; exit 0; }`,
    `${GIT} rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo NOGIT; exit 0; }`,
    `${GIT} rev-parse --abbrev-ref HEAD`, `echo ${SEP}`,
    `${GIT} log -1 --format='%H${US}%h${US}%s${US}%an${US}%cr${US}%ct'`, `echo ${SEP}`,
    `${GIT} remote get-url origin 2>/dev/null`, `echo ${SEP}`,
    `${GIT} status --porcelain -uno 2>/dev/null | wc -l`, `echo ${SEP}`,
    `${GIT} for-each-ref --format='%(refname:short)' refs/remotes/origin 2>/dev/null | grep -v '^origin$' | grep -v '/HEAD$' | sed 's|^origin/||' | head -100`, `echo ${SEP}`,
    `${GIT} symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null | sed 's|^origin/||'`, `echo ${SEP}`,
    `${GIT} tag --sort=-creatordate 2>/dev/null | head -20`, `echo ${SEP}`,
    `${GIT} rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null`,
    'true', // a missing upstream (detached HEAD) is not an error
  ].join('\n'), { timeout: 30000 });
  const t = stdout.trim();
  if (t === 'NODIR') throw new HttpError(404, 'Folder not found');
  if (t === 'NOGIT') return { isRepo: false };
  const [branch, last, remote, dirty, branches, defaultBranch, tags, upstream] = stdout.split(SEP).map((s) => s.trim());
  const [hash, short, subject, author, ago, ts] = last.split(US);
  return {
    isRepo: true,
    branch: branch === 'HEAD' ? null : branch, // null = detached (a specific commit is deployed)
    detached: branch === 'HEAD',
    head: { hash, short, subject, author, ago, time: Number(ts) },
    remote: remote || null,
    dirty: Number(dirty) || 0,
    branches: branches ? branches.split('\n').filter(Boolean) : [],
    defaultBranch: defaultBranch || null,
    tags: tags ? tags.split('\n').filter(Boolean) : [],
    upstream: upstream || null,
  };
}

const JS_DEPS = /^(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|\.npmrc)$/;
const PHP_DEPS = /^(composer\.json|composer\.lock)$/;

// What deploying `ref` would change. Fetches first so the view is current.
async function preview(id, dir, owner, ref = {}) {
  const info = await gitInfo(id, dir, owner);
  if (!info.isRepo) return { git: info };
  const fetch = await runAs(id, owner, `cd ${q(dir)} && ${GIT} fetch --prune --tags origin 2>&1`, { timeout: 120000 }).catch((e) => ({ error: e.message }));
  const fetchError = fetch.error ? fetch.error.split('\n').slice(-3).join(' ') : null;
  const fresh = fetchError ? info : await gitInfo(id, dir, owner);

  const branch = ref.type === 'branch' ? ref.value : fresh.branch || ref.branch || fresh.defaultBranch;
  let target;
  if (ref.type === 'commit') {
    if (!REF_RE.test(ref.value || '')) throw new HttpError(400, 'Enter a commit hash or tag');
    target = ref.value;
  } else {
    if (!branch || !REF_RE.test(branch)) throw new HttpError(400, 'Choose a branch');
    target = `origin/${branch}`;
  }

  const SEP = '@@@';
  const r = await runAs(id, owner, [
    `cd ${q(dir)}`,
    `T=$(${GIT} rev-parse --verify --quiet ${q(`${target}^{commit}`)}) || { echo NOTARGET; exit 0; }`,
    'echo "$T"', `echo ${SEP}`,
    `${GIT} log -1 --format='%h${US}%s${US}%an${US}%cr' "$T"`, `echo ${SEP}`,
    `${GIT} log --format='%h${US}%s${US}%an${US}%cr' -50 HEAD.."$T"`, `echo ${SEP}`,
    `${GIT} log --format='%h${US}%s${US}%an${US}%cr' -50 "$T"..HEAD`, `echo ${SEP}`,
    `${GIT} diff --name-status HEAD "$T" | head -400`,
  ].join('\n'), { timeout: 30000 });
  if (r.stdout.trim() === 'NOTARGET') throw new HttpError(404, ref.type === 'commit' ? `Commit or tag "${ref.value}" not found` : `Branch "${branch}" not found on origin`);
  const [targetHash, targetLine, incoming, outgoing, diff] = r.stdout.split(SEP).map((s) => s.trim());
  const commitRows = (text) => text.split('\n').filter(Boolean).map((l) => {
    const [short, subject, author, ago] = l.split(US);
    return { short, subject, author, ago };
  });
  const [tShort, tSubject, tAuthor, tAgo] = targetLine.split(US);
  const files = diff.split('\n').filter(Boolean).map((l) => {
    const [status, ...rest] = l.split('\t');
    return { status: status[0], file: rest[rest.length - 1] };
  });
  const names = files.map((f) => f.file);

  // Missing dependency folders always mean "install".
  const dirs = await runAs(id, owner, `cd ${q(dir)} && { [ -d node_modules ] && echo node_modules; [ -d vendor ] && echo vendor; [ -f package.json ] && echo package.json; [ -f composer.json ] && echo composer.json; }; true`);
  const present = new Set(dirs.stdout.split('\n').map((s) => s.trim()));

  return {
    git: fresh,
    fetchError,
    target: { type: ref.type || 'latest', branch: ref.type === 'commit' ? null : branch, ref: target, hash: targetHash, short: tShort, subject: tSubject, author: tAuthor, ago: tAgo },
    upToDate: targetHash === fresh.head.hash,
    incoming: commitRows(incoming),
    outgoing: commitRows(outgoing), // commits that would be undone (deploying an older commit)
    files,
    flags: {
      jsDeps: names.some((n) => JS_DEPS.test(P.basename(n)) && !n.includes('/')) || (present.has('package.json') && !present.has('node_modules')),
      phpDeps: names.some((n) => PHP_DEPS.test(n)) || (present.has('composer.json') && !present.has('vendor')),
      migrations: files.filter((f) => f.status === 'A' && /^database\/migrations\//.test(f.file)).map((f) => P.basename(f.file)),
      envExample: names.includes('.env.example'),
    },
  };
}

router.get('/git/status', wrap(async (req, res) => {
  res.json(await gitInfo(req.params.id, absPath(req.query.path), userOf(req, req.query.runAs)));
}));

// ---------- deploy plan ----------
const INSTALL_RE = /^(npm (ci|install)|yarn( install)?|pnpm (i|install)|bun install|composer install)( [^&|;]*)?$/;
const isGitStep = (s) => /^git pull\b/.test(s.command.trim());
function depsKind(s) {
  if (s.when === 'always') return null;
  const c = s.command.trim();
  if (s.when === 'deps' || INSTALL_RE.test(c)) return /^composer/.test(c) ? 'php' : 'js';
  return null;
}

router.post('/deploy/plan', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const cwd = absPath(b.cwd);
  const owner = userOf(req, b.runAs);
  const steps = Array.isArray(b.steps) ? b.steps.filter((s) => s && typeof s.command === 'string') : [];
  const kind = ['node', 'laravel'].includes(b.kind) ? b.kind : null;
  const key = kind ? String(b.key || '') : null;
  const rel = await releaseState(id, cwd);
  const ref = { ...(b.ref || {}) };
  if (rel.enabled && ref.type !== 'commit' && !ref.branch) ref.branch = rel.releases.find((r) => r.current)?.branch || undefined;
  const pv = await preview(id, cwd, owner, ref);

  // Zero-downtime mode: build a fresh release, switch, health-check, clean up.
  if (rel.enabled && pv.git?.isRepo && kind) {
    const settings = settingsOf(id, kind, key);
    const pipe = releasePipeline({
      app: cwd, base: rel.base, kind, name: kind === 'node' ? key : null, target: pv.target,
      steps, flags: pv.flags, settings, canRoot: canBeRoot(id), release: releaseName(),
    });
    return res.json({
      ...pv,
      git: { ...pv.git, dirty: 0 }, // shared links show up as changes; releases are never edited in place
      mode: 'releases',
      releases: { current: rel.current, count: rel.releases.length, health: settings.health, keep: settings.keep },
      cwd: pipe.cwd,
      steps: [...pipe.steps.map((s) => ({ ...s, enabled: true })), ...pipe.skipped.map((s) => ({ label: s.label, command: '', enabled: true, skip: true, reason: s.reason }))],
      hasGitStep: true,
    });
  }
  const hasGitStep = steps.some((s) => s.enabled && isGitStep(s));
  const out = steps.map((s) => ({ ...s }));
  if (pv.git.isRepo) {
    const t = pv.target;
    for (const s of out) {
      if (!s.enabled || !isGitStep(s)) continue;
      if (t.type === 'commit') {
        s.command = `${GIT} fetch --tags origin && git checkout --detach ${t.hash}`;
        s.label = `Check out ${t.short}`;
      } else {
        s.command = `git fetch origin ${q(t.branch)} && git checkout ${q(t.branch)} && git merge --ff-only ${q(`origin/${t.branch}`)}`;
        s.label = `Get latest code (${t.branch} → ${t.short})`;
      }
    }
    for (const s of out) {
      const kind = s.enabled ? depsKind(s) : null;
      if (kind === 'js' && !pv.flags.jsDeps) Object.assign(s, { skip: true, reason: 'No JavaScript dependency changes' });
      if (kind === 'php' && !pv.flags.phpDeps) Object.assign(s, { skip: true, reason: 'No PHP dependency changes' });
    }
  }
  res.json({ ...pv, steps: out, hasGitStep });
}));

// ---------- history ----------
const KINDS = new Set(['node', 'laravel']);
function kindKey(req, src) {
  const kind = String(src.kind || '');
  const key = String(src.key || '');
  if (!KINDS.has(kind) || !key) throw new HttpError(400, 'Invalid app');
  return [kind, key];
}
router.get('/deploy/history', wrap(async (req, res) => {
  const [kind, key] = kindKey(req, req.query);
  await syncAutoRuns(req.params.id, kind, key).catch(() => {}); // pull in deploys the server did on its own
  res.json(listHistory(req.params.id, kind, key));
}));
router.get('/deploy/history/:entry', wrap(async (req, res) => {
  const [kind, key] = kindKey(req, req.query);
  const e = getHistory(req.params.id, kind, key, req.params.entry);
  if (!e) throw new HttpError(404, 'Not found');
  res.json(e);
}));

// ---------- every app on this server ----------
router.get('/deploy/apps', wrap(async (req, res) => {
  const id = req.params.id;
  const apps = [];
  const pm2 = await listApps(id).catch(() => null);
  const seen = new Set();
  for (const a of pm2 || []) {
    if (seen.has(a.name)) continue;
    seen.add(a.name);
    apps.push({ kind: 'node', key: a.name, name: a.name, cwd: a.cwd, status: a.status, runAs: null });
  }
  for (const p of vault.getServer(id)?.laravelProjects || []) apps.push({ kind: 'laravel', key: p.path, name: p.name, cwd: p.path, status: null, runAs: null });
  if (apps.length) {
    // One round trip: git branch/commit + owner for every folder.
    const script = apps.map((a, i) => [
      `echo "@@APP ${i}"`,
      `if cd ${q(a.cwd)} 2>/dev/null; then stat -c %U .; ${GIT} rev-parse --abbrev-ref HEAD 2>/dev/null || echo -; ${GIT} log -1 --format='%h${US}%s${US}%cr' 2>/dev/null || echo; fi`,
    ].join('\n')).join('\n');
    const { stdout } = await (canBeRoot(id) ? runRoot(id, `${script}\ntrue`) : run(id, `${script}\ntrue`));
    for (const chunk of stdout.split('@@APP ').slice(1)) {
      const lines = chunk.split('\n');
      const a = apps[Number(lines[0])];
      if (!a || lines.length < 3) continue;
      a.owner = lines[1]?.trim() || null;
      const branch = lines[2]?.trim();
      const [short, subject, ago] = (lines[3] || '').split(US);
      a.git = branch && branch !== '-' ? { branch: branch === 'HEAD' ? null : branch, short, subject, ago } : null;
      if (a.kind === 'laravel') a.runAs = a.owner;
    }
  }
  for (const a of apps) {
    const d = getDeploy(id, a.kind, a.key);
    a.configured = !!d;
    a.lastDeploy = d?.lastDeploy || null;
  }
  res.json(apps);
}));

// Fetch + count incoming commits for one app (for "check all for updates").
router.post('/deploy/check', wrap(async (req, res) => {
  const b = req.body || {};
  const pv = await preview(req.params.id, absPath(b.cwd), userOf(req, b.runAs), {});
  res.json({ isRepo: !!pv.git.isRepo, incoming: pv.incoming?.length || 0, upToDate: !!pv.upToDate, fetchError: pv.fetchError || null, target: pv.target || null });
}));

// ---------- connect a Git repo ----------
function parseRepo(url) {
  const s = String(url || '').trim();
  let m = s.match(/^git@([\w.-]+):([\w.-]+)\/([\w.-]+?)(\.git)?$/);
  if (m) return { url: s, ssh: true, host: m[1], owner: m[2], repo: m[3] };
  m = s.match(/^ssh:\/\/git@([\w.-]+)(?::\d+)?\/([\w.-]+)\/([\w.-]+?)(\.git)?$/);
  if (m) return { url: s, ssh: true, host: m[1], owner: m[2], repo: m[3] };
  m = s.match(/^https:\/\/([\w.-]+)\/([\w.-]+)\/([\w.-]+?)(\.git)?\/?$/);
  if (m) return { url: s, ssh: false, host: m[1], owner: m[2], repo: m[3] };
  throw new HttpError(400, 'Paste a Git URL like git@github.com:you/app.git or https://github.com/you/app.git');
}
const keyPathFor = (r) => `~/.ssh/serverly_${r.host.replace(/[^\w]/g, '_')}_${r.owner}_${r.repo}`.replace(/[^\w~/.-]/g, '_');
const sshCmd = (keyPath) => `ssh -i ${keyPath} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`;
function keysUrl(r) {
  if (r.host === 'github.com') return `https://github.com/${r.owner}/${r.repo}/settings/keys/new`;
  if (r.host === 'gitlab.com') return `https://gitlab.com/${r.owner}/${r.repo}/-/settings/repository`;
  if (r.host === 'bitbucket.org') return `https://bitbucket.org/${r.owner}/${r.repo}/admin/access-keys/`;
  return null;
}

// Create (or reuse) a deploy key for this repo, for the user who'll own the code.
router.post('/git/deploy-key', wrap(async (req, res) => {
  const id = req.params.id;
  const r = parseRepo(req.body?.url);
  const user = userOf(req, req.body?.user);
  if (!r.ssh) return res.json({ needed: false, repo: r });
  const kp = keyPathFor(r);
  const { stdout } = await runAs(id, user, `mkdir -p ~/.ssh && chmod 700 ~/.ssh && { [ -f ${kp} ] || ssh-keygen -q -t ed25519 -N '' -C ${q(`serverly-deploy@${r.repo}`)} -f ${kp}; } && cat ${kp}.pub`);
  res.json({ needed: true, repo: r, publicKey: stdout.trim(), addKeyUrl: keysUrl(r), keyPath: kp });
}));

// Can we read the repo? Returns its branches.
router.post('/git/test', wrap(async (req, res) => {
  const id = req.params.id;
  const r = parseRepo(req.body?.url);
  const user = userOf(req, req.body?.user);
  const env = r.ssh ? `GIT_SSH_COMMAND=${q(sshCmd(keyPathFor(r)))} ` : 'GIT_TERMINAL_PROMPT=0 ';
  try {
    const { stdout } = await runAs(id, user, `${env}git ls-remote --heads --symref ${q(r.url)} 2>&1`, { timeout: 45000 });
    const branches = [...stdout.matchAll(/refs\/heads\/(\S+)$/gm)].map((m) => m[1]);
    const def = (stdout.match(/ref: refs\/heads\/(\S+)\s+HEAD/) || [])[1] || branches[0] || null;
    res.json({ ok: true, branches, defaultBranch: def });
  } catch (err) {
    const msg = err.message;
    const hint = /Permission denied|publickey|Repository not found|could not read Username|Authentication failed/i.test(msg)
      ? r.ssh ? 'Access denied — add the deploy key to the repository (with read access) and try again.' : 'Access denied — this looks like a private repo. Use the SSH URL (git@…) so Serverly can set up a deploy key.'
      : msg.split('\n').slice(-2).join(' ');
    res.json({ ok: false, error: hint });
  }
}));

// Steps to clone (run through the task socket so you see the output live).
router.post('/git/clone-plan', wrap(async (req, res) => {
  const id = req.params.id;
  const r = parseRepo(req.body?.url);
  const user = userOf(req, req.body?.user);
  const dir = absPath(req.body?.dir);
  const branch = String(req.body?.branch || '');
  if (branch && !REF_RE.test(branch)) throw new HttpError(400, 'Invalid branch');
  const check = await (canBeRoot(id) ? runRoot : run)(id, `if [ -e ${q(dir)} ] && [ -n "$(ls -A ${q(dir)} 2>/dev/null)" ]; then echo NOTEMPTY; fi; true`);
  if (check.stdout.includes('NOTEMPTY')) throw new HttpError(409, `${dir} already exists and isn’t empty — choose a new folder`);
  // Make sure the folder exists and belongs to the code owner.
  const me = connInfo(id)?.user;
  const prep = `mkdir -p ${q(dir)} && chown ${q(user)}: ${q(dir)}`;
  if (user !== me) {
    if (!canBeRoot(id)) throw new HttpError(403, `Cloning as ${user} needs root. Add your sudo password in the server settings.`);
    await runRoot(id, prep);
  } else {
    await run(id, `mkdir -p ${q(dir)}`).catch(async () => {
      if (!canBeRoot(id)) throw new HttpError(403, `You can’t create ${dir}. Pick a folder in your home directory, or add your sudo password.`);
      await runRoot(id, prep);
    });
  }
  const env = r.ssh ? `GIT_SSH_COMMAND=${q(sshCmd(keyPathFor(r)))} ` : '';
  const steps = [
    { label: `Clone ${r.owner}/${r.repo}`, command: `${env}git clone --progress ${branch ? `--branch ${q(branch)} ` : ''}${q(r.url)} .` },
  ];
  if (r.ssh) steps.push({ label: 'Remember the deploy key for future pulls', command: `git config core.sshCommand ${q(sshCmd(keyPathFor(r)))}` });
  steps.push({ label: 'Detect the project type', command: 'if [ -f artisan ]; then echo "→ Laravel project"; elif [ -f package.json ]; then echo "→ Node.js project"; else echo "→ Project files cloned"; fi' });
  res.json({ cwd: dir, runAs: user, steps });
}));

router.get('/git/detect', wrap(async (req, res) => {
  const dir = absPath(req.query.path);
  const { stdout } = await (canBeRoot(req.params.id) ? runRoot : run)(req.params.id, `cd ${q(dir)} && { [ -f artisan ] && echo laravel; [ -f package.json ] && echo node; }; true`);
  res.json({ laravel: stdout.includes('laravel'), node: stdout.includes('node') });
}));

export default router;
