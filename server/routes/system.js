// Services (systemd) and log sources.
import { Router } from 'express';
import { canBeRoot, exec, q, run, runRoot, asRoot, getClient } from '../ssh/manager.js';

const router = Router({ mergeParams: true });

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    next(err);
  }
};

const UNIT_RE = /^[a-zA-Z0-9@._:\\-]+\.service$/;
const ACTIONS = new Set(['start', 'stop', 'restart', 'reload', 'enable', 'disable']);

// Services people actually care about on a web server, shown first.
const IMPORTANT = /^(nginx|apache2|httpd|caddy|mysql|mysqld|mariadb|postgresql.*|redis.*|php.*-fpm|supervisor|supervisord|docker|containerd|ssh|sshd|cron|crond|ufw|firewalld|fail2ban|pm2-.*|memcached|mongod|rabbitmq-server|elasticsearch|meilisearch|laravel.*|horizon.*)\.service$/;

function unitName(raw) {
  const name = String(raw || '');
  const unit = name.endsWith('.service') ? name : `${name}.service`;
  if (!UNIT_RE.test(unit)) {
    const e = new Error('Invalid service name');
    e.status = 400;
    throw e;
  }
  return unit;
}

// Use root when we can (more complete info), otherwise the normal user.
const best = (id, cmd, opts) => (canBeRoot(id) ? runRoot(id, cmd, opts) : run(id, cmd, opts));

// ---------- services ----------
router.get('/services', wrap(async (req, res) => {
  const id = req.params.id;
  const has = await exec(id, 'command -v systemctl');
  if (has.code !== 0) return res.json({ systemd: false, services: [] });

  const SEP = '@@@';
  const { stdout } = await exec(id, [
    'systemctl list-units --type=service --all --no-legend --plain --no-pager 2>/dev/null',
    `echo ${SEP}`,
    'systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null',
  ].join('; '));
  const [unitsText = '', filesText = ''] = stdout.split(SEP);

  const map = new Map();
  for (const line of unitsText.split('\n')) {
    const m = line.trim().replace(/^●\s*/, '').match(/^(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!m) continue;
    const [, name, load, active, sub, description] = m;
    if (load === 'not-found') continue;
    map.set(name, { name, load, active, sub, description, enabled: null });
  }
  for (const line of filesText.split('\n')) {
    const [name, state] = line.trim().split(/\s+/);
    if (!name?.endsWith('.service')) continue;
    if (map.has(name)) map.get(name).enabled = state;
    else if (!name.includes('@.') && ['enabled', 'disabled', 'masked'].includes(state)) {
      map.set(name, { name, load: state === 'masked' ? 'masked' : 'loaded', active: 'inactive', sub: 'dead', description: '', enabled: state });
    }
  }
  const services = [...map.values()].map((s) => ({ ...s, important: IMPORTANT.test(s.name) }));
  services.sort((a, b) => a.name.localeCompare(b.name));
  res.json({ systemd: true, canManage: canBeRoot(id), services });
}));

const SHOW_PROPS = [
  'Description', 'ActiveState', 'SubState', 'UnitFileState', 'LoadState', 'MainPID', 'MemoryCurrent', 'CPUUsageNSec',
  'ActiveEnterTimestamp', 'InactiveEnterTimestamp', 'FragmentPath', 'ExecMainStatus', 'Result', 'NRestarts', 'TasksCurrent', 'User',
];

async function showUnit(id, unit) {
  const { stdout } = await exec(id, `systemctl show ${q(unit)} --no-pager -p ${SHOW_PROPS.join(',')}`);
  const props = {};
  for (const line of stdout.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) props[line.slice(0, i)] = line.slice(i + 1);
  }
  return props;
}

router.get('/services/:name', wrap(async (req, res) => {
  const id = req.params.id;
  const unit = unitName(req.params.name);
  const props = await showUnit(id, unit);
  // `systemctl status` exits non-zero for stopped/failed units; that's fine here.
  const status = await exec(id, `systemctl status ${q(unit)} --no-pager -l -n 0 2>&1`);
  res.json({ name: unit, props, status: status.stdout.trim() });
}));

router.post('/services/:name/:action', wrap(async (req, res) => {
  const id = req.params.id;
  const unit = unitName(req.params.name);
  const action = req.params.action;
  if (!ACTIONS.has(action)) return res.status(400).json({ error: 'Unknown action' });
  // Add the reason from the journal, which is what people actually need.
  const withLog = async (err) => {
    const why = await best(id, `journalctl -u ${q(unit)} -n 15 --no-pager -o cat 2>/dev/null`).catch(() => null);
    err.message = `${err.message}${why?.stdout?.trim() ? `\n\nRecent log:\n${why.stdout.trim()}` : ''}`;
    return err;
  };
  try {
    await runRoot(id, `systemctl ${action} ${q(unit)}`, { timeout: 120000 });
  } catch (err) {
    if (err.code === 'NEEDS_ROOT') throw err;
    throw await withLog(err);
  }
  let props = await showUnit(id, unit);
  // Simple services report "started" right away and may crash a moment later.
  if (['start', 'restart'].includes(action)) {
    await new Promise((r) => setTimeout(r, 1500));
    props = await showUnit(id, unit);
    if (props.ActiveState !== 'active' && props.ActiveState !== 'activating' && props.ActiveState !== 'reloading') {
      const err = new Error(`${unit} stopped right after starting (state: ${props.ActiveState}${props.Result && props.Result !== 'success' ? `, ${props.Result}` : ''}).`);
      err.status = 400;
      err.props = props;
      throw await withLog(err);
    }
  }
  res.json({ ok: true, props });
}));

// ---------- logs ----------
const LOG_CANDIDATES = [
  '/var/log/syslog', '/var/log/messages', '/var/log/auth.log', '/var/log/secure', '/var/log/kern.log', '/var/log/ufw.log',
  '/var/log/fail2ban.log', '/var/log/cloud-init-output.log', '/var/log/dpkg.log', '/var/log/apt/history.log',
  '/var/log/nginx/*.log', '/var/log/apache2/*.log', '/var/log/httpd/*log', '/var/log/caddy/*.log',
  '/var/log/mysql/*.log', '/var/log/mariadb/*.log', '/var/log/postgresql/*.log', '/var/log/redis/*.log', '/var/log/mongodb/*.log',
  '/var/log/php*-fpm.log', '/var/log/php*/*.log', '/var/log/supervisor/*.log', '/var/log/letsencrypt/letsencrypt.log',
  '/root/.pm2/logs/*.log', '/home/*/.pm2/logs/*.log',
];

router.get('/logs/sources', wrap(async (req, res) => {
  const id = req.params.id;
  const cmd = `for f in ${LOG_CANDIDATES.join(' ')}; do [ -f "$f" ] && stat -c '%s %Y %n' "$f"; done 2>/dev/null; true`;
  const { stdout } = await best(id, cmd);
  const files = stdout.trim().split('\n').filter(Boolean).map((line) => {
    const m = line.match(/^(\d+) (\d+) (.+)$/);
    return m && { path: m[3], size: Number(m[1]), mtime: Number(m[2]) };
  }).filter(Boolean);
  const journal = (await exec(id, 'command -v journalctl')).code === 0;
  res.json({ files, journal, root: canBeRoot(id) });
}));

// Download the full current content of a log file.
router.get('/logs/download', wrap(async (req, res) => {
  const id = req.params.id;
  const file = String(req.query.path || '');
  if (!file.startsWith('/') || file.includes('\0')) return res.status(400).json({ error: 'Invalid path' });
  const { command, input } = canBeRoot(id) ? asRoot(id, `cat -- ${q(file)}`) : { command: `cat -- ${q(file)}`, input: '' };
  getClient(id).exec(command, (err, stream) => {
    if (err) return res.status(500).json({ error: err.message });
    stream.end(input);
    const name = file.split('/').pop() || 'log.txt';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`);
    stream.stderr.resume();
    stream.pipe(res);
    res.on('close', () => stream.close());
  });
}));

export default router;
