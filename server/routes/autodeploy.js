// Deploy on push, without exposing anything to the internet: a small script on
// the server (run every minute by cron, as the app owner) fetches the branch
// and runs the same pipeline Serverly would when a new commit appears.
// Results are written to the server and imported into Serverly's history.
import { Router } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { canBeRoot, connInfo, exec, getSftp, q, run, runAs, runRoot } from '../ssh/manager.js';
import { vault } from '../storage/vault.js';
import { getDeploy, recordDeploy } from '../storage/deploys.js';
import { addHistory } from '../storage/history.js';
import { GIT_STEP_RE, INSTALL_RE, releasePipeline, releaseState, settingsOf } from './releases.js';
import { NODE_PREFIX } from './node.js';
import { sendNotification, validWebhook } from '../notify.js';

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
function appKey(src) {
  const kind = String(src.kind || '');
  const key = String(src.key || '');
  if (!['node', 'laravel'].includes(kind) || !key) throw new HttpError(400, 'Invalid app');
  return [kind, key];
}
const slugOf = (kind, key) => `${kind}-${crypto.createHash('sha1').update(`${kind}|${key}`).digest('hex').slice(0, 10)}`;

function saveAuto(serverId, kind, key, patch) {
  const server = vault.getServer(serverId);
  const k = `${kind}:${key}`;
  const deploys = { ...(server.deploys || {}) };
  const prev = deploys[k] || getDeploy(serverId, kind, key) || {};
  deploys[k] = { ...prev, autodeploy: patch === null ? null : { ...(prev.autodeploy || {}), ...patch } };
  vault.updateServer(serverId, { deploys });
  return deploys[k].autodeploy;
}
const autoOf = (serverId, kind, key) => getDeploy(serverId, kind, key)?.autodeploy || null;

async function homeOf(id, user) {
  const { stdout } = await exec(id, `getent passwd ${q(user)} | cut -d: -f6`);
  const home = stdout.trim();
  if (!home.startsWith('/')) throw new HttpError(400, `User ${user} not found`);
  return home;
}

// Steps with run-time placeholders: __REL__ __HASH__ __SHORT__ __JSDEPS__ __PHPDEPS__
async function runtimeSteps(id, { cwd, kind, key, steps, branch }) {
  const rel = await releaseState(id, cwd);
  const skippedRoot = [];
  let list;
  let stepCwd;
  if (rel.enabled) {
    const pipe = releasePipeline({
      app: cwd, base: rel.base, kind, name: kind === 'node' ? key : null,
      target: { hash: '__HASH__', short: '__SHORT__', branch, type: 'latest', ref: 'latest' },
      steps, flags: { runtime: true }, settings: settingsOf(id, kind, key), canRoot: false, release: '__REL__',
    });
    list = pipe.steps;
    stepCwd = rel.base;
  } else {
    stepCwd = cwd;
    list = [];
    for (const s of steps) {
      if (!s.enabled) continue;
      const c = s.command.trim();
      if (GIT_STEP_RE.test(c)) {
        list.push({ label: `Get latest code (${branch} → __SHORT__)`, command: `git fetch origin ${q(branch)} && git checkout ${q(branch)} && git merge --ff-only ${q(`origin/${branch}`)}` });
      } else if (s.when !== 'always' && (s.when === 'deps' || INSTALL_RE.test(c))) {
        const flag = /^composer/.test(c) ? '__PHPDEPS__' : '__JSDEPS__';
        list.push({ label: s.label, command: `if [ "${flag}" = 1 ]; then ${c}; else echo "skipped — no dependency changes"; fi` });
      } else list.push({ label: s.label, command: c });
    }
  }
  for (const s of list) if (s.root) skippedRoot.push(s.label);
  return { mode: rel.enabled ? 'releases' : 'in-place', base: rel.base, cwd: stepCwd, steps: list.filter((s) => !s.root), skippedRoot };
}

function runnerScript({ dir, app, branch, mode, base, cwd, webhook, name, serverName }) {
  const repo = mode === 'releases' ? `--git-dir=${q(`${base}/repo.git`)}` : `-C ${q(app)}`;
  return `#!/usr/bin/env bash
# Serverly auto-deploy for ${app} (${branch}). Managed by Serverly — changes are overwritten.
set -u
DIR=${q(dir)}
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
${NODE_PREFIX}
exec 9>"$DIR/lock"; flock -n 9 || exit 0
GIT="git -c safe.directory=*"
cd ${q(app)} 2>/dev/null || exit 0
if ! $GIT ${repo} fetch -q origin ${q(branch)} 2>"$DIR/fetch.err"; then date -u +%FT%TZ >> "$DIR/fetch.err"; exit 0; fi
TARGET=$($GIT ${repo} rev-parse ${q(`origin/${branch}`)}) || exit 0
LIVE=$($GIT -C ${q(app)} rev-parse HEAD 2>/dev/null)
[ "$TARGET" = "$LIVE" ] && exit 0
[ -e "$DIR/failed-$TARGET" ] && exit 0
CHANGED=$($GIT ${repo} diff --name-only "$LIVE" "$TARGET" 2>/dev/null)
JS=0; PHP=0
echo "$CHANGED" | grep -qE '^(package\\.json|package-lock\\.json|yarn\\.lock|pnpm-lock\\.yaml|bun\\.lockb?|\\.npmrc)$' && JS=1
echo "$CHANGED" | grep -qE '^composer\\.(json|lock)$' && PHP=1
REL=$(date -u +%Y%m%d-%H%M%S)-$(od -An -N2 -tx2 /dev/urandom | tr -d ' \\n'); SHORT=\${TARGET:0:7}
FROM=$($GIT -C ${q(app)} log -1 --format='%h%x1f%s' 2>/dev/null)
mkdir -p "$DIR/runs"; LOG="$DIR/runs/$REL.log"
START=$SECONDS; ok=1; failed=""
{
  echo "Auto-deploy: new commit $SHORT on ${branch}"
  for s in "$DIR"/steps/*.sh; do
    sed -e "s/__REL__/$REL/g; s/__HASH__/$TARGET/g; s/__SHORT__/$SHORT/g; s/__JSDEPS__/$JS/g; s/__PHPDEPS__/$PHP/g" "$s" > "$DIR/.step"
    label=$(head -1 "$DIR/.step" | sed 's/^# //')
    printf '\\n\\033[1;36m▶ %s\\033[0m\\n' "$label"
    if ! (cd ${q(cwd)} && bash "$DIR/.step" < /dev/null); then ok=0; failed="$label"; printf '\\n\\033[1;31m✖ "%s" failed. Stopped here.\\033[0m\\n' "$label"; break; fi
  done
  [ "$ok" = 1 ] && printf '\\n\\033[1;32m✔ Auto-deploy finished.\\033[0m\\n'
} > "$LOG" 2>&1
TO=$($GIT -C ${q(app)} log -1 --format='%h%x1f%s' 2>/dev/null)
[ "$ok" = 1 ] || touch "$DIR/failed-$TARGET"
printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$REL" "$ok" "$FROM" "$TO" "$failed" "$((SECONDS-START))" >> "$DIR/runs.tsv"
ls -1 "$DIR/runs" | sort | head -n -30 | while read f; do rm -f "$DIR/runs/$f"; done
WEBHOOK=${q(webhook || '')}
if [ -n "$WEBHOOK" ]; then
  if [ "$ok" = 1 ]; then MSG="✅ ${name} deployed on ${serverName} — $SHORT $(echo "$TO" | cut -d$'\\x1f' -f2) (automatic)"; else MSG="❌ ${name} auto-deploy failed on ${serverName} at “$failed”"; fi
  MSG=$(printf '%s' "$MSG" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
  case "$WEBHOOK" in *discord.com/api/webhooks*|*discordapp.com/api/webhooks*) BODY="{\\"content\\":\\"$MSG\\"}";; *) BODY="{\\"text\\":\\"$MSG\\"}";; esac
  curl -s -m 10 -H 'Content-Type: application/json' -d "$BODY" "$WEBHOOK" >/dev/null 2>&1 || true
fi
`;
}

function bundleScript({ dir, files, cronLine, slug }) {
  // Writes every file with a quoted heredoc (no expansion), then installs the cron entry.
  const parts = ['set -e', `rm -rf ${q(`${dir}/steps`)}`, `mkdir -p ${q(`${dir}/steps`)} ${q(`${dir}/runs`)}`, `chmod 700 ${q(dir)}`];
  for (const [file, content] of files) {
    const tag = `SERVERLY_EOF_${crypto.randomBytes(6).toString('hex')}`;
    parts.push(`cat > ${q(`${dir}/${file}`)} <<'${tag}'\n${content}\n${tag}`);
  }
  parts.push(`chmod 700 ${q(`${dir}/run.sh`)}`);
  // `|| true`: with an empty crontab grep selects nothing and "fails", which set -e would treat as fatal.
  parts.push(`{ crontab -l 2>/dev/null | grep -v ${q(`serverly-autodeploy ${slug}`)} || true; echo ${q(cronLine)}; } | crontab -`);
  return parts.join('\n');
}

async function uploadTmp(id, content) {
  const sftp = await getSftp(id);
  const tmp = `/tmp/.vpsp-auto-${crypto.randomBytes(6).toString('hex')}`;
  // Private: the bundle can contain the notification webhook (a secret).
  await new Promise((ok, fail) => sftp.writeFile(tmp, Buffer.from(content, 'utf8'), { mode: 0o600 }, (e) => (e ? fail(e) : ok())));
  return tmp;
}

// Import runs the server did on its own into local history.
export async function syncAutoRuns(id, kind, key) {
  const auto = autoOf(id, kind, key);
  if (!auto?.dir || !auto.owner) return 0;
  const since = auto.lastImported || '';
  const { stdout } = await runAs(id, auto.owner, `cat ${q(`${auto.dir}/runs.tsv`)} 2>/dev/null | tail -50; true`).catch(() => ({ stdout: '' }));
  const rows = stdout.split('\n').filter(Boolean).map((l) => l.split('\t')).filter((r) => r[0] > since);
  let last = since;
  for (const [rel, ok, from, to, failed, secs] of rows) {
    const log = await runAs(id, auto.owner, `tail -c 300000 ${q(`${auto.dir}/runs/${rel}.log`)} 2>/dev/null; true`).then((r) => r.stdout).catch(() => '');
    const [fs, fsub] = (from || '').split('\x1f');
    const [ts, tsub] = (to || '').split('\x1f');
    const m = rel.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
    const at = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.now();
    const entry = { at, finishedAt: at + Number(secs) * 1000, ok: ok === '1', cancelled: false, failedStep: null, failedLabel: failed || null, duration: Number(secs) * 1000, runAs: auto.owner, auto: true, ref: { type: 'auto', value: auto.branch }, from: fs ? { short: fs, subject: fsub } : null, to: ts ? { short: ts, subject: tsub } : null, skipped: [], steps: [], log };
    addHistory(id, kind, key, entry);
    recordDeploy(id, kind, key, { at, ok: entry.ok, duration: entry.duration, auto: true });
    last = rel;
  }
  if (last !== since) saveAuto(id, kind, key, { lastImported: last });
  return rows.length;
}

router.get('/autodeploy/status', wrap(async (req, res) => {
  const id = req.params.id;
  const [kind, key] = appKey(req.query);
  const auto = autoOf(id, kind, key);
  const notify = getDeploy(id, kind, key)?.notify || null;
  if (!auto?.enabled) return res.json({ enabled: false, notify: notify ? { webhook: notify.webhook ? '••••' + notify.webhook.slice(-6) : null, desktop: !!notify.desktop } : null });
  const imported = await syncAutoRuns(id, kind, key).catch(() => 0);
  const { stdout } = await runAs(id, auto.owner, [
    `crontab -l 2>/dev/null | grep -c ${q(`serverly-autodeploy ${auto.slug}`)}`,
    'echo @@@',
    `tail -3 ${q(`${auto.dir}/fetch.err`)} 2>/dev/null`,
    'echo @@@',
    `ls ${q(auto.dir)}/failed-* 2>/dev/null | wc -l`,
    'true',
  ].join('; ')).catch(() => ({ stdout: '' }));
  const [cron, fetchErr, failedCount] = stdout.split('@@@').map((s) => s.trim());
  const saved = getDeploy(id, kind, key);
  const stepsHash = crypto.createHash('sha1').update(JSON.stringify([saved?.steps || [], saved?.releases || {}])).digest('hex');
  res.json({
    enabled: true,
    branch: auto.branch,
    owner: auto.owner,
    mode: auto.mode,
    cronInstalled: Number(cron) > 0,
    fetchError: fetchErr || null,
    blockedCommits: Number(failedCount) || 0,
    stale: auto.stepsHash !== stepsHash,
    skippedRoot: auto.skippedRoot || [],
    imported,
    notify: notify ? { webhook: notify.webhook ? '••••' + notify.webhook.slice(-6) : null, desktop: !!notify.desktop } : null,
  });
}));

router.post('/autodeploy/enable', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const [kind, key] = appKey(b);
  const saved = getDeploy(id, kind, key);
  if (!saved?.steps) throw new HttpError(400, 'Save this app’s deploy steps first (Deploy tab → Edit steps → Save, or run one deploy).');
  const cwd = saved.cwd;
  const owner = String(saved.runAs || b.runAs || connInfo(id)?.user || '');
  if (!/^[a-z_][a-z0-9_.-]*\$?$/i.test(owner)) throw new HttpError(400, 'Invalid owner');
  const branch = String(b.branch || '');
  if (!/^[\w./-]{1,100}$/.test(branch)) throw new HttpError(400, 'Choose a branch');
  if (!saved.steps.some((s) => s.enabled && GIT_STEP_RE.test(s.command.trim())) && !(await releaseState(id, cwd)).enabled) {
    throw new HttpError(400, 'The deploy steps don’t pull from Git, so there’s nothing to watch. Add a “git pull” step first.');
  }
  const me = connInfo(id)?.user;
  if (owner !== me && !canBeRoot(id)) throw new HttpError(403, `Installing auto-deploy for ${owner} needs root. Add your sudo password in the server settings.`);

  const plan = await runtimeSteps(id, { cwd, kind, key, steps: saved.steps, branch });
  const home = await homeOf(id, owner);
  const slug = slugOf(kind, key);
  const dir = `${home}/.serverly/autodeploy/${slug}`;
  const webhook = getDeploy(id, kind, key)?.notify?.webhook || '';
  const name = kind === 'node' ? key : P.basename(key);
  const serverName = (vault.getServer(id)?.name || 'server').replace(/[^\w .-]/g, '');
  const files = [
    ['run.sh', runnerScript({ dir, app: cwd, branch, mode: plan.mode, base: plan.base, cwd: plan.cwd, webhook, name: name.replace(/[^\w .-]/g, ''), serverName })],
    ...plan.steps.map((s, i) => [`steps/${String(i + 1).padStart(2, '0')}.sh`, `# ${s.label.replace(/\n/g, ' ')}\n${NODE_PREFIX}\n${s.command}`]),
  ];
  const cronLine = `* * * * * bash ${dir}/run.sh >/dev/null 2>&1 # serverly-autodeploy ${slug}`;
  const tmp = await uploadTmp(id, bundleScript({ dir, files, cronLine, slug }));
  try {
    if (owner === me) await run(id, `bash ${q(tmp)}`, { timeout: 60000 });
    else await runRoot(id, `chown ${q(owner)} ${q(tmp)} && runuser -u ${q(owner)} -- bash ${q(tmp)}; rc=$?; rm -f ${q(tmp)}; exit $rc`, { timeout: 60000 });
  } finally {
    await run(id, `rm -f ${q(tmp)}`).catch(() => {});
  }
  // Don't redeploy the commit that's live right now; start watching from here.
  const stepsHash = crypto.createHash('sha1').update(JSON.stringify([saved.steps, saved.releases || {}])).digest('hex');
  const auto = saveAuto(id, kind, key, { enabled: true, branch, owner, dir, slug, mode: plan.mode, stepsHash, skippedRoot: plan.skippedRoot, lastImported: autoOf(id, kind, key)?.lastImported || '' });
  res.json({ ok: true, ...auto });
}));

router.post('/autodeploy/disable', wrap(async (req, res) => {
  const id = req.params.id;
  const [kind, key] = appKey(req.body || {});
  const auto = autoOf(id, kind, key);
  if (auto?.dir) {
    await syncAutoRuns(id, kind, key).catch(() => {});
    await runAs(id, auto.owner, `(crontab -l 2>/dev/null | grep -v ${q(`serverly-autodeploy ${auto.slug}`)}) | crontab -; rm -rf ${q(auto.dir)}; true`);
  }
  saveAuto(id, kind, key, { enabled: false, dir: null });
  res.json({ ok: true });
}));

// Clear "don't retry" markers so a failed commit is tried again.
router.post('/autodeploy/retry', wrap(async (req, res) => {
  const id = req.params.id;
  const [kind, key] = appKey(req.body || {});
  const auto = autoOf(id, kind, key);
  if (!auto?.dir) throw new HttpError(400, 'Auto-deploy isn’t on');
  await runAs(id, auto.owner, `rm -f ${q(auto.dir)}/failed-*; true`);
  res.json({ ok: true });
}));

// ---------- notifications ----------
router.put('/notify/settings', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const [kind, key] = appKey(b);
  const server = vault.getServer(id);
  const k = `${kind}:${key}`;
  const deploys = { ...(server.deploys || {}) };
  const prev = deploys[k] || getDeploy(id, kind, key) || {};
  const notify = { ...(prev.notify || {}) };
  if (b.webhook !== undefined) {
    if (b.webhook && !validWebhook(b.webhook)) throw new HttpError(400, 'Paste the full https:// webhook URL from Slack, Discord or Telegram');
    notify.webhook = b.webhook || null;
  }
  if (b.desktop !== undefined) notify.desktop = !!b.desktop;
  deploys[k] = { ...prev, notify };
  vault.updateServer(id, { deploys });
  res.json({ ok: true, webhook: notify.webhook ? '••••' + notify.webhook.slice(-6) : null, desktop: !!notify.desktop, autodeployNeedsUpdate: !!prev.autodeploy?.enabled && b.webhook !== undefined });
}));

router.post('/notify/test', wrap(async (req, res) => {
  const id = req.params.id;
  const [kind, key] = appKey(req.body || {});
  const url = req.body?.webhook || getDeploy(id, kind, key)?.notify?.webhook;
  if (!url) throw new HttpError(400, 'Add a webhook URL first');
  await sendNotification(url, `👋 Test from Serverly — deploy notifications for ${kind === 'node' ? key : P.basename(key)} work.`);
  res.json({ ok: true });
}));

export default router;
