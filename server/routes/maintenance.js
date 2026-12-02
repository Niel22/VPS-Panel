// Maintenance: system updates, software installers, firewall (UFW), cron
// jobs and reboot. Installer recipes live here on the server side — the
// browser only says *what* to install, never which commands to run.
import { Router } from 'express';
import crypto from 'node:crypto';
import { canBeRoot, connInfo, exec, getSftp, q, run, runRoot } from '../ssh/manager.js';
import { vault } from '../storage/vault.js';

const router = Router({ mergeParams: true });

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
const needRoot = (id) => {
  if (!canBeRoot(id)) throw new HttpError(403, 'This needs root. Add your sudo password in the server settings.', { code: 'NEEDS_ROOT' });
};
const best = (id, cmd, opts) => (canBeRoot(id) ? runRoot(id, cmd, opts) : run(id, cmd, opts));

async function packageManager(id) {
  const { stdout } = await exec(id, 'command -v apt-get >/dev/null && echo apt || { command -v dnf >/dev/null && echo dnf || { command -v yum >/dev/null && echo yum || echo none; }; }');
  return stdout.trim();
}

const APT = 'DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold';

// ======================= overview & updates =======================
router.get('/maint/overview', wrap(async (req, res) => {
  const id = req.params.id;
  const pm = await packageManager(id);
  const SEP = '@@@';
  const { stdout } = await exec(id, [
    '[ -f /var/run/reboot-required ] && echo yes', `echo ${SEP}`,
    'cat /var/run/reboot-required.pkgs 2>/dev/null | sort -u | head -20', `echo ${SEP}`,
    'stat -c %Y /var/lib/apt/periodic/update-success-stamp /var/cache/apt/pkgcache.bin /var/cache/dnf/last_makecache 2>/dev/null | sort -n | tail -1', `echo ${SEP}`,
    'systemctl is-enabled unattended-upgrades dnf-automatic.timer 2>/dev/null | grep -m1 -x enabled', `echo ${SEP}`,
    'df -P / | tail -1 | awk \'{print $2*1024"|"$3*1024"|"$4*1024}\'', `echo ${SEP}`,
    'cat /proc/uptime | cut -d" " -f1',
  ].join('; '));
  const [reboot, rebootPkgs, lastRefresh, autoUpdates, disk, uptime] = stdout.split(SEP).map((s) => s.trim());
  // needs-restarting (RHEL) tells us about reboots there
  let rebootRequired = reboot === 'yes';
  if (!rebootRequired && (pm === 'dnf' || pm === 'yum')) {
    const r = await exec(id, 'command -v needs-restarting >/dev/null && needs-restarting -r >/dev/null 2>&1; echo $?');
    rebootRequired = r.stdout.trim() === '1';
  }
  const [dTotal, dUsed, dFree] = disk.split('|').map(Number);
  res.json({
    pm,
    os: connInfo(id)?.os || null,
    canRoot: canBeRoot(id),
    rebootRequired,
    rebootPkgs: rebootPkgs ? rebootPkgs.split('\n') : [],
    lastRefresh: Number(lastRefresh) || null,
    autoUpdates: autoUpdates === 'enabled',
    disk: { total: dTotal, used: dUsed, free: dFree },
    uptime: Number(uptime) || null,
  });
}));

router.get('/maint/updates', wrap(async (req, res) => {
  const id = req.params.id;
  const pm = await packageManager(id);
  let packages = [];
  if (pm === 'apt') {
    const { stdout } = await exec(id, 'apt list --upgradable 2>/dev/null');
    packages = stdout.split('\n').map((l) => l.match(/^([^/\s]+)\/(\S+)\s+(\S+)\s+\S+(?:\s+\[upgradable from:\s+([^\]]+)\])?/)).filter(Boolean)
      .map(([, name, suite, version, from]) => ({ name, version, from: from || null, security: /-security/.test(suite) }));
  } else if (pm === 'dnf' || pm === 'yum') {
    const { stdout } = await exec(id, `${pm} -q check-update 2>/dev/null; true`, { timeout: 180000 });
    packages = stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 3 && /\./.test(p[0]) && !/^(Obsoleting|Security:)/.test(p[0]))
      .map(([name, version, repo]) => ({ name: name.replace(/\.[^.]+$/, ''), version, from: null, security: /security/i.test(repo) }));
  }
  res.json({ pm, packages });
}));

// Steps for update actions (run through the task socket as root).
router.get('/maint/update-steps', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const pm = await packageManager(id);
  const action = String(req.query.action || '');
  const S = {
    apt: {
      refresh: [{ label: 'Refresh package lists', command: 'apt-get update' }],
      upgrade: [
        { label: 'Refresh package lists', command: 'apt-get update' },
        { label: 'Install updates', command: `${APT} upgrade` },
      ],
      cleanup: [
        { label: 'Remove packages no longer needed', command: `${APT} autoremove --purge` },
        { label: 'Clear downloaded package files', command: 'apt-get clean' },
        { label: 'Shrink system journal to 200 MB', command: 'journalctl --vacuum-size=200M' },
      ],
    },
    dnf: {
      refresh: [{ label: 'Refresh package metadata', command: 'dnf -y makecache' }],
      upgrade: [{ label: 'Install updates', command: 'dnf -y upgrade' }],
      cleanup: [
        { label: 'Remove packages no longer needed', command: 'dnf -y autoremove' },
        { label: 'Clear package cache', command: 'dnf clean all' },
        { label: 'Shrink system journal to 200 MB', command: 'journalctl --vacuum-size=200M' },
      ],
    },
  };
  S.yum = { refresh: [{ label: 'Refresh package metadata', command: 'yum -y makecache' }], upgrade: [{ label: 'Install updates', command: 'yum -y update' }], cleanup: [{ label: 'Clear package cache', command: 'yum clean all' }] };
  const steps = S[pm]?.[action];
  if (!steps) throw new HttpError(400, pm === 'none' ? 'No supported package manager (apt/dnf/yum) found' : 'Unknown action');
  res.json({ steps });
}));

// ======================= software catalog =======================
const ENSURE_CURL = {
  apt: { label: 'Make sure curl is installed', command: `apt-get update && ${APT} install curl ca-certificates gnupg` },
  dnf: { label: 'Make sure curl is installed', command: 'dnf -y install curl ca-certificates' },
};

// detect: shell that prints a version (or nothing if missing).
const CATALOG = [
  { id: 'nginx', bin: 'nginx', name: 'Nginx', group: 'Web', desc: 'Web server & reverse proxy for your domains', detect: 'nginx -v 2>&1 | sed "s/.*\\///"' },
  { id: 'certbot', bin: 'certbot', name: 'Certbot', group: 'Web', desc: 'Free HTTPS certificates (Let’s Encrypt)', detect: 'certbot --version 2>&1 | awk "{print \\$2}"' },
  { id: 'node', bin: 'node', name: 'Node.js', group: 'Node.js', desc: 'JavaScript runtime (system-wide, from NodeSource)', detect: 'node -v', versions: ['24', '22', '20'], defaultVersion: '22' },
  { id: 'pm2', bin: 'pm2', name: 'PM2', group: 'Node.js', desc: 'Keeps Node apps running and starts them on boot', detect: 'pm2 -v 2>/dev/null | tail -1', needs: 'node' },
  { id: 'php', bin: 'php', name: 'PHP + PHP-FPM', group: 'PHP', desc: 'PHP with the extensions Laravel needs', detect: 'php -r "echo PHP_VERSION;"' },
  { id: 'composer', bin: 'composer', name: 'Composer', group: 'PHP', desc: 'PHP package manager (official installer, checksum verified)', detect: 'composer --version 2>/dev/null | awk "{print \\$3}"', needs: 'php' },
  { id: 'mariadb', bin: 'mariadb', name: 'MariaDB', group: 'Databases', desc: 'MySQL-compatible database server', detect: 'mariadb --version 2>/dev/null | grep -o "[0-9]*\\.[0-9]*\\.[0-9]*-MariaDB" | head -1', conflicts: 'mysql' },
  { id: 'mysql', bin: 'mysqld', name: 'MySQL', group: 'Databases', desc: 'MySQL database server', detect: 'mysqld --version 2>/dev/null | grep -v MariaDB | grep -o "[0-9]*\\.[0-9]*\\.[0-9]*" | head -1', conflicts: 'mariadb' },
  { id: 'postgresql', name: 'PostgreSQL', group: 'Databases', desc: 'PostgreSQL database server', detect: '( ls -d /usr/lib/postgresql/*/bin/postgres 2>/dev/null | sed "s|/usr/lib/postgresql/\\([^/]*\\)/.*|\\1|"; command -v postgres >/dev/null && postgres --version | grep -o "[0-9][0-9.]*" ) | head -1' },
  { id: 'redis', bin: 'redis-server', name: 'Redis', group: 'Databases', desc: 'In-memory cache & queue backend', detect: 'redis-server --version 2>/dev/null | grep -o "v=[0-9.]*" | cut -d= -f2' },
  { id: 'supervisor', bin: 'supervisord', name: 'Supervisor', group: 'Tools', desc: 'Keeps queue workers running', detect: 'supervisord -v 2>/dev/null' },
  { id: 'git', bin: 'git', name: 'Git', group: 'Tools', desc: 'Pull your code from GitHub/GitLab', detect: 'git --version 2>/dev/null | awk "{print \\$3}"' },
  { id: 'docker', bin: 'docker', name: 'Docker', group: 'Tools', desc: 'Containers (official get.docker.com installer)', detect: 'docker --version 2>/dev/null | grep -o "[0-9]*\\.[0-9]*\\.[0-9]*" | head -1' },
  { id: 'ufw', bin: 'ufw', name: 'UFW firewall', group: 'Security', desc: 'Simple firewall (managed in the Firewall tab)', detect: 'ufw version 2>/dev/null | head -1 | awk "{print \\$2}"' },
  { id: 'fail2ban', bin: 'fail2ban-client', name: 'Fail2ban', group: 'Security', desc: 'Bans IPs that keep guessing SSH passwords', detect: 'fail2ban-client --version 2>/dev/null | grep -o "[0-9.]*" | head -1' },
  { id: 'essentials', name: 'Essentials', group: 'Tools', desc: 'curl, zip, unzip, htop', detect: 'command -v zip >/dev/null && command -v unzip >/dev/null && command -v htop >/dev/null && echo installed' },
];

function recipe(item, pm, version, user) {
  const a = (pkgs, after = []) => [
    { label: 'Refresh package lists', command: 'apt-get update' },
    { label: `Install ${item.name}`, command: `${APT} install ${pkgs}` },
    ...after,
  ];
  const d = (pkgs, after = []) => [{ label: `Install ${item.name}`, command: `${pm} -y install ${pkgs}` }, ...after];
  const enable = (svc) => ({ label: `Start ${svc} and enable it on boot`, command: `systemctl enable --now ${svc}` });
  const R = {
    nginx: { apt: a('nginx', [enable('nginx')]), dnf: d('nginx', [enable('nginx')]) },
    certbot: { apt: a('certbot python3-certbot-nginx'), dnf: d('certbot python3-certbot-nginx') },
    node: {
      apt: [ENSURE_CURL.apt,
        { label: `Add the NodeSource repository (Node ${version})`, command: `curl -fsSL https://deb.nodesource.com/setup_${version}.x -o /tmp/nodesource_setup.sh && bash /tmp/nodesource_setup.sh; rc=$?; rm -f /tmp/nodesource_setup.sh; exit $rc` },
        { label: `Install Node.js ${version}`, command: `${APT} install nodejs` }],
      dnf: [ENSURE_CURL.dnf,
        { label: `Add the NodeSource repository (Node ${version})`, command: `curl -fsSL https://rpm.nodesource.com/setup_${version}.x -o /tmp/nodesource_setup.sh && bash /tmp/nodesource_setup.sh; rc=$?; rm -f /tmp/nodesource_setup.sh; exit $rc` },
        { label: `Install Node.js ${version}`, command: `${pm} -y install nodejs` }],
    },
    pm2: {
      any: [{ label: 'Install PM2 globally', command: 'npm install -g pm2' }],
    },
    php: {
      apt: a('php-fpm php-cli php-common php-mysql php-pgsql php-sqlite3 php-xml php-mbstring php-curl php-zip php-bcmath php-intl php-gd php-redis unzip'),
      dnf: d('php-fpm php-cli php-common php-mysqlnd php-pgsql php-xml php-mbstring php-zip php-bcmath php-intl php-gd unzip', [enable('php-fpm')]),
    },
    composer: {
      any: [{
        label: 'Download, verify & install Composer',
        command: [
          'cd /tmp',
          'EXPECTED="$(curl -fsSL https://composer.github.io/installer.sig)"',
          'php -r "copy(\'https://getcomposer.org/installer\', \'composer-setup.php\');"',
          'ACTUAL="$(php -r "echo hash_file(\'sha384\', \'composer-setup.php\');")"',
          'if [ -z "$EXPECTED" ] || [ "$EXPECTED" != "$ACTUAL" ]; then echo "Installer checksum mismatch — not installing" >&2; rm -f composer-setup.php; exit 1; fi',
          'php composer-setup.php --quiet --install-dir=/usr/local/bin --filename=composer; rc=$?',
          'rm -f composer-setup.php',
          'exit $rc',
        ].join('\n'),
      }],
    },
    mariadb: { apt: a('mariadb-server', [enable('mariadb')]), dnf: d('mariadb-server', [enable('mariadb')]) },
    mysql: { apt: a('mysql-server', [enable('mysql')]), dnf: d('mysql-server', [enable('mysqld')]) },
    postgresql: {
      apt: a('postgresql', [enable('postgresql')]),
      dnf: d('postgresql-server', [{ label: 'Initialise the database cluster', command: 'postgresql-setup --initdb || true' }, enable('postgresql')]),
    },
    redis: { apt: a('redis-server', [enable('redis-server')]), dnf: d('redis', [enable('redis')]) },
    supervisor: { apt: a('supervisor', [enable('supervisor')]), dnf: d('supervisor', [enable('supervisord')]) },
    git: { apt: a('git'), dnf: d('git') },
    docker: {
      any: [
        { label: 'Download the official Docker installer', command: 'curl -fsSL https://get.docker.com -o /tmp/get-docker.sh' },
        { label: 'Install Docker', command: 'sh /tmp/get-docker.sh; rc=$?; rm -f /tmp/get-docker.sh; exit $rc' },
        enable('docker'),
        ...(user && user !== 'root' ? [{ label: `Let ${user} use docker (log in again to apply)`, command: `usermod -aG docker ${q(user)}` }] : []),
      ],
    },
    ufw: { apt: a('ufw'), dnf: d('ufw') },
    fail2ban: { apt: a('fail2ban', [enable('fail2ban')]), dnf: d('fail2ban', [enable('fail2ban')]) },
    essentials: { apt: a('curl zip unzip htop'), dnf: d('curl zip unzip htop') },
  };
  const r = R[item.id];
  const steps = r?.any || r?.[pm === 'yum' ? 'dnf' : pm];
  if (!steps) throw new HttpError(400, `No installer for ${item.name} on this system (${pm})`);
  return steps;
}

router.get('/maint/software', wrap(async (req, res) => {
  const id = req.params.id;
  const pm = await packageManager(id);
  const SEP = '@@@';
  // Only ask for a version if the program exists (else bash's "not found" text would look like one).
  const script = CATALOG.map((c) => `${c.bin ? `command -v ${c.bin} >/dev/null 2>&1 && ` : ''}(${c.detect}) 2>/dev/null | head -1; echo ${SEP}`).join('\n');
  const { stdout } = await best(id, `export PATH="$PATH:/usr/local/bin:/usr/sbin:/sbin"\n${script}`, { timeout: 60000 });
  const out = stdout.split(SEP).map((s) => s.trim());
  res.json({
    pm,
    canRoot: canBeRoot(id),
    items: CATALOG.map((c, i) => ({
      id: c.id, name: c.name, group: c.group, desc: c.desc, versions: c.versions || null, defaultVersion: c.defaultVersion || null,
      needs: c.needs || null, conflicts: c.conflicts || null, installed: !!out[i], version: out[i] && out[i] !== 'installed' ? out[i].replace(/^v/, '') : null,
    })),
  });
}));

router.get('/maint/install-steps', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const item = CATALOG.find((c) => c.id === req.query.id);
  if (!item) throw new HttpError(404, 'Unknown software');
  const version = item.versions ? String(req.query.version || item.defaultVersion) : null;
  if (item.versions && !item.versions.includes(version)) throw new HttpError(400, 'Unsupported version');
  const pm = await packageManager(id);
  if (pm === 'none') throw new HttpError(400, 'No supported package manager (apt/dnf/yum) found');
  res.json({ steps: recipe(item, pm, version, connInfo(id)?.user) });
}));

// ======================= firewall (UFW) =======================
router.get('/maint/firewall', wrap(async (req, res) => {
  const id = req.params.id;
  const has = await exec(id, 'command -v ufw || ls /usr/sbin/ufw 2>/dev/null');
  const firewalld = (await exec(id, 'systemctl is-active firewalld 2>/dev/null')).stdout.trim() === 'active';
  const sshPort = Number(vault.getServer(id)?.port) || 22;
  if (!has.stdout.trim()) return res.json({ installed: false, firewalld, sshPort, canRoot: canBeRoot(id) });
  if (!canBeRoot(id)) return res.json({ installed: true, needsRoot: true, firewalld, sshPort, canRoot: false });
  const SEP = '@@@';
  const { stdout } = await runRoot(id, `ufw status verbose; echo ${SEP}; ufw status numbered; echo ${SEP}; ufw app list 2>/dev/null | tail -n +2`);
  const [verbose, numbered, apps] = stdout.split(SEP);
  const active = /Status:\s+active/.test(verbose);
  const defaults = (verbose.match(/Default:\s*(.+)/) || [])[1] || '';
  const rules = numbered.split('\n').map((l) => l.match(/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)\s*(IN|OUT|FWD)?\s+(.+?)\s*$/)).filter(Boolean)
    .map(([, num, to, action, dir, from]) => ({ num: Number(num), to: to.trim(), action, direction: dir || 'IN', from: from.trim(), v6: /\(v6\)/.test(to) }));
  res.json({
    installed: true,
    active,
    defaults,
    rules,
    apps: apps.split('\n').map((s) => s.trim()).filter(Boolean),
    firewalld,
    sshPort,
    canRoot: true,
  });
}));

router.post('/maint/firewall/rule', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const b = req.body || {};
  const action = ['allow', 'deny', 'limit', 'reject'].includes(b.action) ? b.action : null;
  if (!action) throw new HttpError(400, 'Choose allow, deny, reject or limit');
  let cmd;
  if (b.app) {
    if (!/^[\w .()-]{1,60}$/.test(b.app)) throw new HttpError(400, 'Invalid app profile');
    cmd = `ufw ${action} ${q(b.app)}`;
  } else {
    const port = String(b.port || '').trim();
    if (!/^\d{1,5}(:\d{1,5})?$/.test(port) || port.split(':').some((p) => Number(p) < 1 || Number(p) > 65535)) throw new HttpError(400, 'Port must be a number (e.g. 3306) or a range (e.g. 6000:6100)');
    const proto = ['tcp', 'udp'].includes(b.proto) ? b.proto : port.includes(':') ? 'tcp' : null;
    const from = String(b.from || '').trim();
    if (from && !/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(from)) throw new HttpError(400, 'From must be an IP address or range like 203.0.113.0/24');
    cmd = from
      ? `ufw ${action} from ${q(from)} to any port ${port}${proto ? ` proto ${proto}` : ''}`
      : `ufw ${action} ${port}${proto ? `/${proto}` : ''}`;
  }
  const { stdout } = await runRoot(id, `${cmd} 2>&1`);
  res.json({ ok: true, output: stdout.trim() });
}));

router.delete('/maint/firewall/rule/:num', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const num = Number(req.params.num);
  if (!Number.isInteger(num) || num < 1) throw new HttpError(400, 'Invalid rule');
  // Don't let the last rule that keeps SSH open be deleted by accident.
  const sshPort = Number(vault.getServer(id)?.port) || 22;
  const { stdout } = await runRoot(id, 'ufw status numbered');
  const rules = stdout.split('\n').map((l) => l.match(/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|LIMIT|DENY|REJECT)/)).filter(Boolean);
  const isSsh = (to, act) => (act === 'ALLOW' || act === 'LIMIT') && (new RegExp(`^${sshPort}(/tcp)?\\b`).test(to) || /^OpenSSH\b/.test(to));
  const target = rules.find((r) => Number(r[1]) === num);
  if (!target) throw new HttpError(404, 'Rule not found (the list may have changed — refresh)');
  const v6 = (to) => /\(v6\)/.test(to); // IPv4 and IPv6 rules protect different connections
  const otherSsh = rules.filter((r) => Number(r[1]) !== num && isSsh(r[2], r[3]) && v6(r[2]) === v6(target[2]));
  if (isSsh(target[2], target[3]) && !otherSsh.length && !req.query.confirmSsh) {
    throw new HttpError(409, `This rule keeps SSH (port ${sshPort}) open. Deleting it can lock you and this app out of the server.`, { code: 'SSH_RULE' });
  }
  await runRoot(id, `ufw --force delete ${num}`);
  res.json({ ok: true });
}));

router.post('/maint/firewall/:action', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const sshPort = Number(vault.getServer(id)?.port) || 22;
  if (req.params.action === 'enable') {
    // Always allow SSH first so turning the firewall on can't lock you out.
    await runRoot(id, `ufw allow ${sshPort}/tcp >/dev/null && ufw --force enable`);
  } else if (req.params.action === 'disable') {
    await runRoot(id, 'ufw disable');
  } else throw new HttpError(400, 'Unknown action');
  res.json({ ok: true, sshPort });
}));

// ======================= cron =======================
const USER_RE = /^[a-z_][a-z0-9_.-]*\$?$/i;

router.get('/maint/cron', wrap(async (req, res) => {
  const id = req.params.id;
  const me = connInfo(id)?.user;
  const user = String(req.query.user || me);
  if (!USER_RE.test(user)) throw new HttpError(400, 'Invalid user');
  if (user !== me) needRoot(id);
  const read = user === me ? 'crontab -l 2>&1; true' : `crontab -l -u ${q(user)} 2>&1; true`;
  const { stdout } = user === me ? await run(id, read) : await runRoot(id, read);
  const raw = /^no crontab for/m.test(stdout) ? '' : stdout;
  // Users worth offering: you, root, anyone with a crontab, and common app users.
  let users = [me];
  if (canBeRoot(id)) {
    const list = await runRoot(id, 'ls -1 /var/spool/cron/crontabs /var/spool/cron 2>/dev/null | grep -v ":$" | grep -v "^crontabs$"; getent passwd www-data nginx deploy 2>/dev/null | cut -d: -f1; true');
    users = [...new Set([me, 'root', ...list.stdout.split('\n').map((s) => s.trim()).filter((u) => USER_RE.test(u))])];
  }
  res.json({ user, me, users, raw, canRoot: canBeRoot(id) });
}));

router.put('/maint/cron', wrap(async (req, res) => {
  const id = req.params.id;
  const me = connInfo(id)?.user;
  const user = String(req.body?.user || me);
  if (!USER_RE.test(user)) throw new HttpError(400, 'Invalid user');
  if (user !== me) needRoot(id);
  let raw = String(req.body?.raw ?? '');
  if (raw.length > 100000) throw new HttpError(400, 'Crontab is too large');
  if (raw && !raw.endsWith('\n')) raw += '\n'; // cron ignores a last line without newline
  // Upload to a private temp file, then let `crontab` validate & install it.
  const sftp = await getSftp(id);
  const tmp = `/tmp/.vpsp-cron-${crypto.randomBytes(6).toString('hex')}`;
  await new Promise((ok, fail) => sftp.writeFile(tmp, Buffer.from(raw, 'utf8'), { mode: 0o600 }, (e) => (e ? fail(e) : ok())));
  try {
    if (user === me) await run(id, `crontab ${q(tmp)}`);
    else await runRoot(id, `crontab -u ${q(user)} ${q(tmp)}`);
  } catch (err) {
    throw new HttpError(400, `Cron rejected this: ${err.message}`);
  } finally {
    await run(id, `rm -f ${q(tmp)}`).catch(() => {});
  }
  res.json({ ok: true });
}));

// ======================= power =======================
router.post('/maint/reboot', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  // Detach so the command survives the SSH session ending.
  await runRoot(id, 'nohup sh -c "sleep 2; systemctl reboot || shutdown -r now" >/dev/null 2>&1 &');
  res.json({ ok: true });
}));

export default router;
