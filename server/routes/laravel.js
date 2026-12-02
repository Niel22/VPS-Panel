// Laravel tools: find projects, inspect their health, fix permissions,
// queue workers (Supervisor), the scheduler (cron) and deploy settings.
// Artisan/Composer commands themselves run through the task socket, as the
// project owner, so cache and log files never end up owned by the wrong user.
import { Router } from 'express';
import path from 'node:path';
import { canBeRoot, connInfo, exec, q, run, runRoot } from '../ssh/manager.js';
import { vault } from '../storage/vault.js';
import { getDeploy, removeDeploy, saveDeploy } from '../storage/deploys.js';
import { cleanSteps } from './node.js';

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
    next(err);
  }
};

function absPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) throw new HttpError(400, 'Invalid project path');
  return P.normalize(p).replace(/(.)\/+$/, '$1');
}
const validUser = (u) => /^[a-z_][a-z0-9_.-]*\$?$/i.test(u);

// Read-only commands: as root when possible (sees everything), else as you.
const best = (id, cmd, opts) => (canBeRoot(id) ? runRoot(id, cmd, opts) : run(id, cmd, opts));
const needRoot = (id, what) => {
  if (!canBeRoot(id)) throw new HttpError(403, `${what} needs root. Add your sudo password in the server settings.`, { code: 'NEEDS_ROOT' });
};

// Run a command as the project owner (falls back to your user without root).
function asOwner(id, owner, cmd) {
  const me = connInfo(id)?.user;
  if (!owner || owner === me || !canBeRoot(id)) return run(id, cmd, { timeout: 60000 });
  return runRoot(id, `runuser -u ${q(owner)} -- bash -c ${q(cmd)}`, { timeout: 60000 });
}

// ---------- saved project list ----------
const projectsOf = (id) => vault.getServer(id)?.laravelProjects || [];
function saveProjects(id, list) {
  vault.updateServer(id, { laravelProjects: list });
}

router.get('/laravel/projects', (req, res) => {
  res.json({ projects: projectsOf(req.params.id) });
});

router.post('/laravel/scan', wrap(async (req, res) => {
  const id = req.params.id;
  const { stdout } = await best(
    id,
    'find /var/www /srv /home /opt /usr/share/nginx -maxdepth 5 -name artisan -type f -not -path "*/vendor/*" -not -path "*/node_modules/*" 2>/dev/null | head -50; true',
    { timeout: 60000 },
  );
  const found = stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((f) => P.dirname(f));
  const list = projectsOf(id);
  const known = new Set(list.map((p) => p.path));
  const added = found.filter((p) => !known.has(p));
  const next = [...list, ...added.map((p) => ({ path: p, name: P.basename(p) }))];
  saveProjects(id, next);
  res.json({ projects: next, added: added.length });
}));

router.post('/laravel/projects', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = absPath(req.body?.path);
  const ok = await best(id, `[ -f ${q(dir + '/artisan')} ] && echo yes || true`);
  if (!ok.stdout.includes('yes')) throw new HttpError(400, 'No artisan file in that folder — is it a Laravel project?');
  const list = projectsOf(id);
  if (!list.some((p) => p.path === dir)) saveProjects(id, [...list, { path: dir, name: P.basename(dir) }]);
  res.json({ projects: projectsOf(id) });
}));

router.delete('/laravel/projects', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = absPath(req.query.path);
  saveProjects(id, projectsOf(id).filter((p) => p.path !== dir));
  removeDeploy(id, 'laravel', dir);
  res.json({ projects: projectsOf(id) });
}));

// ---------- inspect one project ----------
// Only these .env keys are ever read — passwords and keys stay on the server.
const ENV_KEYS = ['APP_NAME', 'APP_ENV', 'APP_DEBUG', 'APP_URL', 'DB_CONNECTION', 'QUEUE_CONNECTION', 'CACHE_STORE', 'CACHE_DRIVER',
  'SESSION_DRIVER', 'MAIL_MAILER', 'LOG_CHANNEL', 'BROADCAST_CONNECTION', 'BROADCAST_DRIVER', 'FILESYSTEM_DISK'];

const SUP_DIRS = '/etc/supervisor/conf.d/*.conf /etc/supervisord.d/*.ini';

async function inspect(id, dir) {
  const SEP = '@@@';
  const cmd = [
    `cd ${q(dir)} 2>/dev/null || { echo NODIR; exit 0; }`,
    '[ -f artisan ] || { echo NOTLARAVEL; exit 0; }',
    'stat -c %U artisan', `echo ${SEP}`,
    `grep -E '^(${ENV_KEYS.join('|')})=' .env 2>/dev/null; grep -qE '^APP_KEY=.+' .env 2>/dev/null && echo APP_KEY_SET=1; [ -f .env ] || echo NO_ENV=1`, `echo ${SEP}`,
    'php -r "echo PHP_VERSION;" 2>/dev/null', `echo ${SEP}`,
    'composer --version 2>/dev/null | head -1', `echo ${SEP}`,
    'grep -A4 \'"name": "laravel/framework"\' composer.lock 2>/dev/null | grep -m1 \'"version"\'', `echo ${SEP}`,
    '[ -f storage/framework/down ] && echo down; [ -f bootstrap/cache/config.php ] && echo config_cached; ls bootstrap/cache/routes*.php >/dev/null 2>&1 && echo routes_cached; [ -L public/storage ] && echo storage_linked; [ -f package.json ] && echo has_package_json; grep -q \'"build"\' package.json 2>/dev/null && echo has_build; grep -q laravel/horizon composer.json 2>/dev/null && echo horizon; [ -d .git ] && echo git; [ -d vendor ] && echo vendor; [ -f package-lock.json ] && echo npm_lock', `echo ${SEP}`,
    'stat -c "%n|%U|%G|%a" storage storage/logs storage/framework bootstrap/cache 2>/dev/null', `echo ${SEP}`,
    'for f in storage/logs/*.log; do [ -f "$f" ] && stat -c "%s|%Y|%n" "$f"; done 2>/dev/null', `echo ${SEP}`,
    'git rev-parse --abbrev-ref HEAD 2>/dev/null; git log -1 --format="%h %s (%cr)" 2>/dev/null', `echo ${SEP}`,
    // web server / PHP-FPM user
    "(grep -hE '^\\s*user\\s*=' /etc/php/*/fpm/pool.d/*.conf /etc/php-fpm.d/*.conf 2>/dev/null | head -1 | sed 's/.*=\\s*//') || true", `echo ${SEP}`,
    "ps -eo user=,comm= 2>/dev/null | grep -E 'php-fpm|nginx|apache2|httpd' | grep -v '^root ' | head -1 | awk '{print $1}'", `echo ${SEP}`,
    `grep -l -F ${q(dir)} ${SUP_DIRS} 2>/dev/null | while read f; do sed -n 's/^\\[program:\\(.*\\)\\]/\\1/p' "$f" | sed "s|$|\\|$f|"; done`, `echo ${SEP}`,
    'command -v supervisorctl >/dev/null && echo yes', `echo ${SEP}`,
    "systemctl list-units --type=service --all --no-legend --plain 'php*-fpm*' 2>/dev/null | awk '{print $1\"|\"$3\"|\"$4}'",
  ].join('\n');
  const { stdout } = await best(id, cmd, { timeout: 30000 });
  if (stdout.trim() === 'NODIR') throw new HttpError(404, 'Project folder not found');
  if (stdout.trim() === 'NOTLARAVEL') throw new HttpError(400, 'This folder has no artisan file');
  const parts = stdout.split(SEP).map((s) => s.trim());
  const [owner, envText, php, composer, laravelVer, flagsText, permsText, logsText, gitText, poolUser, procUser, workersText, hasSupervisor, fpmText] = parts;

  const env = {};
  for (const line of envText.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const flags = new Set(flagsText.split('\n').filter(Boolean));
  const [branch, lastCommit] = gitText.split('\n');
  const webUser = (poolUser || procUser || 'www-data').trim().split(/\s+/)[0];

  return {
    path: dir,
    name: env.APP_NAME || P.basename(dir),
    owner,
    webUser,
    me: connInfo(id)?.user,
    canRoot: canBeRoot(id),
    php: php || null,
    composer: composer ? composer.replace(/^Composer (version )?/i, '').split(' ')[0] : null,
    laravel: (laravelVer.match(/"version":\s*"v?([^"]+)"/) || [])[1] || null,
    env: Object.fromEntries(Object.entries(env).filter(([k]) => ENV_KEYS.includes(k))),
    hasEnv: !env.NO_ENV,
    appKeySet: !!env.APP_KEY_SET,
    down: flags.has('down'),
    configCached: flags.has('config_cached'),
    routesCached: flags.has('routes_cached'),
    storageLinked: flags.has('storage_linked'),
    hasPackageJson: flags.has('has_package_json'),
    hasBuild: flags.has('has_build'),
    horizon: flags.has('horizon'),
    vendor: flags.has('vendor'),
    npmLock: flags.has('npm_lock'),
    git: flags.has('git') && branch ? { branch, lastCommit: lastCommit || null } : null,
    perms: permsText.split('\n').filter(Boolean).map((l) => {
      const [p, user, group, mode] = l.split('|');
      return { path: p, user, group, mode };
    }),
    logs: logsText.split('\n').filter(Boolean).map((l) => {
      const [size, mtime, f] = l.split('|');
      return { path: P.join(dir, f), size: Number(size), mtime: Number(mtime) };
    }).sort((a, b) => b.mtime - a.mtime),
    workers: workersText.split('\n').filter(Boolean).map((l) => {
      const [program, file] = l.split('|');
      return { program, file };
    }),
    supervisor: hasSupervisor === 'yes',
    fpm: fpmText.split('\n').filter(Boolean).map((l) => {
      const [name, active, sub] = l.split('|');
      return { name, active, sub };
    }),
  };
}

router.get('/laravel/project', wrap(async (req, res) => {
  const id = req.params.id;
  const info = await inspect(id, absPath(req.query.path));
  // Can the web server write where Laravel needs to? (needs root to test as another user)
  if (canBeRoot(id) && validUser(info.webUser)) {
    const w = await runRoot(id, `cd ${q(info.path)} && for d in storage storage/logs storage/framework/cache storage/framework/sessions storage/framework/views bootstrap/cache; do [ -d "$d" ] && { runuser -u ${q(info.webUser)} -- test -w "$d" && echo "ok|$d" || echo "no|$d"; }; done; true`).catch(() => null);
    info.writable = w ? w.stdout.trim().split('\n').filter(Boolean).map((l) => {
      const [ok, d] = l.split('|');
      return { path: d, ok: ok === 'ok' };
    }) : null;
  } else info.writable = null;
  // Scheduler cron entry for the owner
  const cronCmd = info.owner === info.me ? 'crontab -l 2>/dev/null; true' : canBeRoot(id) ? `crontab -l -u ${q(info.owner)} 2>/dev/null; true` : null;
  if (cronCmd) {
    const c = await (info.owner === info.me ? run(id, cronCmd) : runRoot(id, cronCmd)).catch(() => ({ stdout: '' }));
    info.scheduler = c.stdout.split('\n').some((l) => !l.trim().startsWith('#') && l.includes('schedule:run') && l.includes(info.path));
  } else info.scheduler = null;
  res.json(info);
}));

// Slow (boots the app, talks to the database), so it's a separate call.
router.get('/laravel/migrations', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = absPath(req.query.path);
  const owner = String(req.query.owner || '');
  if (owner && !validUser(owner)) throw new HttpError(400, 'Invalid owner');
  try {
    const { stdout } = await asOwner(id, owner, `cd ${q(dir)} && php artisan migrate:status --no-ansi --no-interaction 2>&1`);
    const lines = stdout.split('\n');
    const pending = lines.filter((l) => /\bPending\b/.test(l)).map((l) => l.replace(/[.\s]*Pending.*$/, '').replace(/^[\s|]+/, '').trim());
    const ran = lines.filter((l) => /\bRan\b/.test(l)).length;
    res.json({ ok: true, ran, pending });
  } catch (err) {
    res.json({ ok: false, error: err.message.split('\n').slice(-3).join(' ') });
  }
}));

// ---------- permissions ----------
export function permissionCommands(dir, owner, group) {
  const d = 'storage bootstrap/cache';
  return [
    `cd ${q(dir)}`,
    `chown -R ${q(owner)}:${q(group)} ${d}`,
    `find ${d} -type d -exec chmod 2775 {} +`,
    `find ${d} -type f -exec chmod 664 {} +`,
  ];
}

router.post('/laravel/fix-permissions', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id, 'Fixing permissions');
  const dir = absPath(req.body?.path);
  const owner = String(req.body?.owner || '');
  const group = String(req.body?.group || '');
  if (!validUser(owner) || !validUser(group)) throw new HttpError(400, 'Invalid owner or group');
  await runRoot(id, permissionCommands(dir, owner, group).join(' && '), { timeout: 120000 });
  res.json({ ok: true });
}));

// ---------- scheduler ----------
router.post('/laravel/scheduler', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = absPath(req.body?.path);
  const owner = String(req.body?.owner || '');
  if (!validUser(owner)) throw new HttpError(400, 'Invalid owner');
  const me = connInfo(id)?.user;
  const line = `* * * * * cd ${dir} && php artisan schedule:run >> /dev/null 2>&1`;
  // Rewrite the crontab without any old entry for this project, then add ours if enabling.
  const cron = owner === me ? 'crontab' : `crontab -u ${q(owner)}`;
  const script = `(${cron} -l 2>/dev/null | grep -v -F ${q(`cd ${dir} && php artisan schedule:run`)}${req.body?.enabled ? `; echo ${q(line)}` : ''}) | ${cron} -`;
  if (owner === me) await run(id, script);
  else {
    needRoot(id, `Changing ${owner}'s cron jobs`);
    await runRoot(id, script);
  }
  res.json({ ok: true });
}));

// ---------- queue workers (Supervisor) ----------
async function supervisorDir(id) {
  const { stdout } = await exec(id, '[ -d /etc/supervisor/conf.d ] && echo /etc/supervisor/conf.d:conf || { [ -d /etc/supervisord.d ] && echo /etc/supervisord.d:ini; }; true');
  const [dir, ext] = stdout.trim().split(':');
  return dir ? { dir, ext } : null;
}

router.get('/laravel/workers', wrap(async (req, res) => {
  const id = req.params.id;
  const programs = String(req.query.programs || '').split(',').filter(Boolean);
  if (!programs.length) return res.json({ workers: [] });
  if (!canBeRoot(id)) return res.json({ workers: [], needsRoot: true });
  const { stdout } = await runRoot(id, 'supervisorctl status 2>&1; true');
  const workers = stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(\S+)\s+(\S+)\s*(.*)$/);
    return m && { name: m[1], state: m[2], info: m[3] };
  }).filter((w) => w && programs.some((p) => w.name === p || w.name.startsWith(`${p}:`)));
  res.json({ workers });
}));

router.post('/laravel/worker', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id, 'Creating a queue worker');
  const b = req.body || {};
  const dir = absPath(b.path);
  const owner = String(b.owner || '');
  if (!validUser(owner)) throw new HttpError(400, 'Invalid owner');
  const name = String(b.name || '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,48}$/i.test(name)) throw new HttpError(400, 'Worker name: letters, numbers, - and _ only');
  const sup = await supervisorDir(id);
  if (!sup) throw new HttpError(400, 'Supervisor is not installed', { code: 'NO_SUPERVISOR' });
  const numprocs = b.mode === 'horizon' ? 1 : Math.max(1, Math.min(32, Number(b.processes) || 1));
  const tries = Math.max(1, Math.min(20, Number(b.tries) || 3));
  const timeout = Math.max(10, Math.min(86400, Number(b.timeout) || 3600));
  const queue = String(b.queue || '').trim();
  if (queue && !/^[\w,.-]+$/.test(queue)) throw new HttpError(400, 'Invalid queue name(s)');
  const connection = String(b.connection || '').trim();
  if (connection && !/^[\w.-]+$/.test(connection)) throw new HttpError(400, 'Invalid connection');
  const command = b.mode === 'horizon'
    ? `php ${dir}/artisan horizon`
    : `php ${dir}/artisan queue:work${connection ? ` ${connection}` : ''} --sleep=3 --tries=${tries} --max-time=${timeout}${queue ? ` --queue=${queue}` : ''}`;
  const conf = [
    `[program:${name}]`,
    'process_name=%(program_name)s_%(process_num)02d',
    `command=${command}`,
    `directory=${dir}`,
    'autostart=true',
    'autorestart=true',
    'stopasgroup=true',
    'killasgroup=true',
    `user=${owner}`,
    `numprocs=${numprocs}`,
    'redirect_stderr=true',
    `stdout_logfile=${dir}/storage/logs/${name}.log`,
    'stdout_logfile_maxbytes=10MB',
    `stopwaitsecs=${b.mode === 'horizon' ? 3600 : Math.min(timeout + 60, 86400)}`,
    '',
  ].join('\n');
  const file = `${sup.dir}/${name}.${sup.ext}`;
  const exists = await runRoot(id, `[ -e ${q(file)} ] && echo yes || true`);
  if (exists.stdout.includes('yes') && !b.overwrite) throw new HttpError(409, `${file} already exists`, { code: 'EXISTS' });
  await runRoot(id, `printf '%s' ${q(conf)} > ${q(file)} && supervisorctl reread && supervisorctl update`, { timeout: 60000 });
  res.json({ ok: true, file, program: name, conf });
}));

const WORKER_ACTIONS = new Set(['start', 'stop', 'restart']);
router.post('/laravel/worker/:program/:action', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id, 'Controlling queue workers');
  const { program, action } = req.params;
  if (!/^[\w-]+$/.test(program)) throw new HttpError(400, 'Invalid worker');
  if (action === 'remove') {
    const sup = await supervisorDir(id);
    if (!sup) throw new HttpError(400, 'Supervisor is not installed');
    const file = String(req.body?.file || '');
    if (!file.startsWith(sup.dir + '/') || file.includes('..')) throw new HttpError(400, 'Invalid config file');
    await runRoot(id, `supervisorctl stop ${q(`${program}:*`)} >/dev/null 2>&1; rm -f -- ${q(file)} && supervisorctl reread && supervisorctl update`);
    return res.json({ ok: true });
  }
  if (!WORKER_ACTIONS.has(action)) throw new HttpError(400, 'Unknown action');
  await runRoot(id, `supervisorctl ${action} ${q(`${program}:*`)}`);
  res.json({ ok: true });
}));

router.post('/laravel/install-supervisor', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id, 'Installing Supervisor');
  await runRoot(id, [
    'if command -v apt-get >/dev/null; then DEBIAN_FRONTEND=noninteractive apt-get install -y supervisor',
    'elif command -v dnf >/dev/null; then dnf install -y supervisor',
    'elif command -v yum >/dev/null; then yum install -y supervisor',
    'else echo "No supported package manager" >&2; exit 1; fi',
    'systemctl enable --now supervisor 2>/dev/null || systemctl enable --now supervisord',
  ].join('; '), { timeout: 600000 });
  res.json({ ok: true });
}));

// ---------- deploy ----------
export function laravelSteps(info) {
  const art = 'php artisan';
  return [
    { label: 'Maintenance mode on', command: `${art} down --retry=60`, enabled: false },
    info.git && { label: 'Pull latest code', command: 'git pull --ff-only', enabled: true },
    { label: 'Install PHP packages', command: 'composer install --no-dev --optimize-autoloader --no-interaction --prefer-dist', enabled: true },
    info.hasBuild && { label: 'Build frontend assets', command: `${info.npmLock ? 'npm ci' : 'npm install'} && npm run build`, enabled: true },
    { label: 'Run database migrations', command: `${art} migrate --force`, enabled: true },
    { label: 'Cache config, routes & views', command: `${art} config:cache && ${art} route:cache && ${art} view:cache`, enabled: true },
    { label: 'Restart queue workers', command: `${art} queue:restart`, enabled: true },
    { label: 'Maintenance mode off', command: `${art} up`, enabled: false },
  ].filter(Boolean);
}

router.get('/laravel/deploy-config', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = absPath(req.query.path);
  const saved = getDeploy(id, 'laravel', dir);
  if (saved?.steps) return res.json({ ...saved, saved: true });
  const info = await inspect(id, dir);
  res.json({ ...(saved || {}), cwd: dir, steps: laravelSteps(info), runAs: info.owner, saved: false, lastDeploy: saved?.lastDeploy || null });
}));

router.put('/laravel/deploy-config', wrap(async (req, res) => {
  const dir = absPath(req.body?.path);
  const runAs = req.body?.runAs ? String(req.body.runAs) : null;
  if (runAs && !validUser(runAs)) throw new HttpError(400, 'Invalid user');
  const saved = saveDeploy(req.params.id, 'laravel', dir, { cwd: dir, steps: cleanSteps(req.body?.steps), runAs });
  res.json({ ...saved, saved: true });
}));

export default router;
