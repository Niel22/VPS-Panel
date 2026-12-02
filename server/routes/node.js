// Node.js / PM2 tools. Everything runs as your SSH user (PM2 is per-user),
// with nvm and common install paths loaded so `node`/`pm2` are found.
import { Router } from 'express';
import path from 'node:path';
import { exec, q, run, runRoot, canBeRoot } from '../ssh/manager.js';
import { getDeploy, saveDeploy } from '../storage/deploys.js';

const router = Router({ mergeParams: true });
const P = path.posix;

// Loads nvm (if present) and the usual global bin folders, then runs the command in bash.
const NODE_ENV = [
  'export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"',
  '[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1',
  'export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.volta/bin:$HOME/.bun/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"',
].join('; ');
export const nodeCmd = (cmd) => `bash -c ${q(`${NODE_ENV}; ${cmd}`)}`;
export const NODE_PREFIX = `${NODE_ENV}; `; // for steps that already run in bash

const runNode = (id, cmd, opts) => run(id, nodeCmd(cmd), { timeout: 120000, ...opts });
const execNode = (id, cmd, opts) => exec(id, nodeCmd(cmd), { timeout: 60000, ...opts });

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
    next(err);
  }
};

function absPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) throw new HttpError(400, 'Invalid folder path');
  return P.normalize(p).replace(/(.)\/+$/, '$1');
}

// ---------- PM2 ----------
function parseJlist(stdout) {
  const start = stdout.indexOf('[');
  if (start < 0) return [];
  try {
    return JSON.parse(stdout.slice(start));
  } catch {
    const end = stdout.lastIndexOf(']');
    return JSON.parse(stdout.slice(start, end + 1));
  }
}

// Only what the UI needs — PM2's env holds secrets, so it never leaves the server.
function toApp(p) {
  const e = p.pm2_env || {};
  return {
    id: p.pm_id,
    name: p.name,
    pid: p.pid,
    status: e.status,
    cpu: p.monit?.cpu ?? 0,
    memory: p.monit?.memory ?? 0,
    uptime: e.status === 'online' && e.pm_uptime ? e.pm_uptime : null,
    restarts: e.restart_time ?? 0,
    unstableRestarts: e.unstable_restarts ?? 0,
    cwd: e.pm_cwd,
    script: e.pm_exec_path,
    args: Array.isArray(e.args) ? e.args.join(' ') : e.args || '',
    interpreter: e.exec_interpreter,
    mode: e.exec_mode === 'cluster_mode' ? 'cluster' : 'fork',
    instances: e.instances,
    nodeVersion: e.node_version,
    version: e.version && e.version !== 'N/A' ? e.version : null,
    outLog: e.pm_out_log_path,
    errLog: e.pm_err_log_path,
    watch: !!e.watch,
    maxMemory: e.max_memory_restart || null,
    createdAt: e.created_at,
    port: e.env?.PORT || null,
  };
}

export async function listApps(id) {
  const res = await execNode(id, 'pm2 jlist 2>/dev/null');
  if (res.code !== 0) return null;
  return parseJlist(res.stdout).map(toApp);
}

router.get('/node/overview', wrap(async (req, res) => {
  const id = req.params.id;
  const SEP = '@@@';
  const { stdout } = await execNode(id, [
    'command -v node >/dev/null && node -v', `echo ${SEP}`,
    'command -v npm >/dev/null && npm -v 2>/dev/null', `echo ${SEP}`,
    'command -v pm2 >/dev/null && pm2 -v 2>/dev/null | tail -1', `echo ${SEP}`,
    '[ -s "$NVM_DIR/nvm.sh" ] && echo yes', `echo ${SEP}`,
    'for t in yarn pnpm bun git; do command -v $t >/dev/null && echo $t; done', `echo ${SEP}`,
    'echo "$HOME"; whoami', `echo ${SEP}`,
    'systemctl is-enabled "pm2-$(whoami)" 2>/dev/null',
  ].join('; '));
  const [node, npm, pm2, nvm, tools, who, startup] = stdout.split(SEP).map((s) => s.trim());
  const [home, user] = who.split('\n');
  const info = {
    node: node || null,
    npm: npm || null,
    pm2: pm2 || null,
    nvm: nvm === 'yes',
    tools: tools ? tools.split('\n') : [],
    home,
    user,
    startup: startup === 'enabled',
    canRoot: canBeRoot(id),
  };
  info.apps = info.pm2 ? (await listApps(id)) || [] : [];
  res.json(info);
}));

router.get('/node/apps', wrap(async (req, res) => {
  const apps = await listApps(req.params.id);
  if (!apps) throw new HttpError(400, 'Could not read PM2 process list');
  res.json(apps);
}));

const APP_ACTIONS = new Set(['restart', 'reload', 'stop', 'start', 'delete', 'reset']);
// target: a PM2 id (one instance) or an app name (all its instances).
router.post('/node/apps/:target/:action', wrap(async (req, res) => {
  const { target, action } = req.params;
  if (!/^[\w.@-]{1,64}$/.test(target)) throw new HttpError(400, 'Invalid app');
  if (!APP_ACTIONS.has(action)) throw new HttpError(400, 'Unknown action');
  const flags = action === 'restart' || action === 'reload' ? ' --update-env' : '';
  await runNode(req.params.id, `pm2 ${action} ${q(target)}${flags} && { pm2 save --force >/dev/null 2>&1; true; }`);
  res.json({ ok: true, apps: await listApps(req.params.id) });
}));

router.post('/node/pm2/:action', wrap(async (req, res) => {
  const id = req.params.id;
  const action = req.params.action;
  if (action === 'save') await runNode(id, 'pm2 save --force');
  else if (action === 'restart-all') await runNode(id, 'pm2 restart all --update-env && pm2 save --force');
  else if (action === 'startup') {
    // `pm2 startup` prints the exact command that needs root; run it for the user.
    const out = await execNode(id, 'pm2 startup systemd 2>&1');
    const line = out.stdout.split('\n').map((l) => l.trim()).find((l) => /pm2 startup/.test(l) && /env PATH=/.test(l));
    if (line) {
      if (!canBeRoot(id)) throw new HttpError(403, 'Making PM2 start on boot needs root. Add your sudo password in the server settings.', { code: 'NEEDS_ROOT' });
      await runRoot(id, line.replace(/^sudo\s+/, ''), { timeout: 120000 });
    } else if (out.code !== 0) {
      throw new HttpError(400, out.stdout.trim().split('\n').slice(-4).join('\n') || 'pm2 startup failed');
    }
    await runNode(id, 'pm2 save --force');
  } else throw new HttpError(400, 'Unknown action');
  res.json({ ok: true });
}));

router.post('/node/install-pm2', wrap(async (req, res) => {
  const id = req.params.id;
  const { stdout } = await runNode(id, 'command -v npm >/dev/null || { echo NONPM; exit 0; }; p=$(npm config get prefix); [ -w "$p/lib" ] || [ -w "$p" ] && echo USER || echo ROOT');
  if (stdout.includes('NONPM')) throw new HttpError(400, 'npm is not installed, so PM2 can’t be installed. Install Node.js first.');
  if (stdout.includes('USER')) await runNode(id, 'npm install -g pm2', { timeout: 300000 });
  else await runRoot(id, nodeCmd('npm install -g pm2'), { timeout: 300000 });
  res.json({ ok: true });
}));

// ---------- project inspection ----------
export async function inspectProject(id, dir) {
  const SEP = '@@@';
  const r = await exec(id, [
    `cd ${q(dir)} 2>/dev/null || { echo NODIR; exit 0; }`,
    'cat package.json 2>/dev/null', `echo ${SEP}`,
    'ls -1a', `echo ${SEP}`,
    'git rev-parse --abbrev-ref HEAD 2>/dev/null', `echo ${SEP}`,
    'git remote get-url origin 2>/dev/null', `echo ${SEP}`,
    'git log -1 --format="%h %s (%cr)" 2>/dev/null',
  ].join('; '));
  if (r.stdout.trim() === 'NODIR') throw new HttpError(404, 'Folder not found');
  const [pkgText, files, branch, remote, lastCommit] = r.stdout.split(SEP).map((s) => s.trim());
  let pkg = null;
  try {
    pkg = pkgText ? JSON.parse(pkgText) : null;
  } catch {
    pkg = null;
  }
  const list = files.split('\n');
  const has = (f) => list.includes(f);
  return {
    dir,
    isNode: !!pkg,
    name: pkg?.name || P.basename(dir),
    scripts: pkg?.scripts || {},
    main: pkg?.main || null,
    engines: pkg?.engines?.node || null,
    packageManager: has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm',
    hasLock: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock'].some(has),
    hasNodeModules: has('node_modules'),
    hasEnv: has('.env'),
    ecosystem: list.find((f) => /^ecosystem\.config\.(c?js|json|ya?ml)$/.test(f)) || null,
    git: branch ? { branch, remote: remote || null, lastCommit: lastCommit || null } : null,
  };
}

router.get('/node/inspect', wrap(async (req, res) => {
  res.json(await inspectProject(req.params.id, absPath(req.query.path)));
}));

// Suggested deploy steps for a project.
export function defaultSteps(info, appName) {
  const pm = info.packageManager;
  const install = {
    npm: info.hasLock ? 'npm ci' : 'npm install',
    yarn: 'yarn install --frozen-lockfile',
    pnpm: 'pnpm install --frozen-lockfile',
    bun: 'bun install',
  }[pm];
  const runScript = pm === 'npm' ? 'npm run' : `${pm} run`;
  return [
    info.git && { label: 'Pull latest code', command: 'git pull --ff-only', enabled: true },
    { label: 'Install dependencies', command: install, enabled: true },
    info.scripts?.build && { label: 'Build', command: `${runScript} build`, enabled: true },
    appName && { label: 'Restart app (zero-downtime in cluster mode)', command: `pm2 reload ${q(appName)} --update-env && pm2 save --force`, enabled: true },
  ].filter(Boolean);
}

router.get('/node/deploy-config', wrap(async (req, res) => {
  const name = String(req.query.app || '');
  const saved = getDeploy(req.params.id, 'node', name);
  if (saved?.steps) return res.json({ ...saved, saved: true });
  const cwd = absPath(req.query.cwd);
  res.json({ ...(saved || {}), cwd, steps: defaultSteps(await inspectProject(req.params.id, cwd), name), saved: false, lastDeploy: saved?.lastDeploy || null });
}));

function cleanSteps(steps) {
  if (!Array.isArray(steps) || steps.length > 20) throw new HttpError(400, 'Invalid steps');
  return steps.map((s) => ({
    label: String(s.label || 'Step').slice(0, 80),
    command: String(s.command || '').slice(0, 2000),
    enabled: s.enabled !== false,
    ...(s.when === 'always' || s.when === 'deps' ? { when: s.when } : {}),
  })).filter((s) => s.command.trim());
}
export { cleanSteps };

router.put('/node/deploy-config', wrap(async (req, res) => {
  const name = String(req.body?.app || '');
  if (!name) throw new HttpError(400, 'Missing app name');
  const saved = saveDeploy(req.params.id, 'node', name, { cwd: absPath(req.body?.cwd), steps: cleanSteps(req.body?.steps) });
  res.json({ ...saved, saved: true });
}));

// ---------- create a new PM2 app ----------
router.post('/node/apps', wrap(async (req, res) => {
  const id = req.params.id;
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!/^[\w.@-]{1,64}$/.test(name)) throw new HttpError(400, 'App name can only use letters, numbers, dot, dash and underscore');
  const cwd = absPath(b.cwd);
  const existing = (await listApps(id)) || [];
  if (existing.some((a) => a.name === name)) throw new HttpError(409, `A PM2 app named "${name}" already exists`);

  const envVars = Object.entries(b.env || {}).filter(([k]) => k.trim());
  for (const [k] of envVars) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new HttpError(400, `Invalid variable name: ${k}`);
  const envPrefix = envVars.map(([k, v]) => `${k}=${q(String(v))}`).join(' ');

  const instances = b.instances === 'max' ? 'max' : Math.max(1, Math.min(64, Number(b.instances) || 1));
  const opts = [`--name ${q(name)}`, `--cwd ${q(cwd)}`];
  if (instances === 'max' || instances > 1) opts.push(`-i ${instances}`);
  if (b.maxMemory && /^\d+[KMG]$/i.test(b.maxMemory)) opts.push(`--max-memory-restart ${b.maxMemory}`);
  opts.push('--time'); // timestamps in logs

  let start;
  if (b.mode === 'ecosystem') {
    const file = String(b.script || '');
    if (!/^ecosystem\.config\.(c?js|json|ya?ml)$/.test(file)) throw new HttpError(400, 'Invalid ecosystem file');
    start = `pm2 start ${q(file)}`;
  } else if (b.mode === 'npm') {
    const script = String(b.script || 'start');
    if (!/^[\w:.-]+$/.test(script)) throw new HttpError(400, 'Invalid npm script name');
    start = `pm2 start npm ${opts.join(' ')} -- ${script === 'start' ? 'start' : `run ${q(script)}`}`;
  } else {
    const file = String(b.script || '');
    if (!file || file.includes('\0')) throw new HttpError(400, 'Enter the file to run, e.g. server.js or dist/index.js');
    const args = String(b.args || '').trim();
    start = `pm2 start ${q(file)} ${opts.join(' ')}${args ? ` -- ${args}` : ''}`;
  }
  await runNode(id, `cd ${q(cwd)} && ${envPrefix ? `env ${envPrefix} ` : ''}${start} && pm2 save --force`, { timeout: 120000 });
  res.json({ ok: true, apps: await listApps(id) });
}));

export default router;
