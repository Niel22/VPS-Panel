// Domains & SSL (Nginx). Every change is checked with `nginx -t` before
// Nginx is reloaded; if the check fails the change is rolled back, so a typo
// can never take your other sites down.
import { Router } from 'express';
import dns from 'node:dns/promises';
import net from 'node:net';
import { canBeRoot, exec, q, runRoot } from '../ssh/manager.js';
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
    next(err);
  }
};
const needRoot = (id) => {
  if (!canBeRoot(id)) throw new HttpError(403, 'Managing domains needs root. Add your sudo password in the server settings.', { code: 'NEEDS_ROOT' });
};

const DOMAIN_RE = /^(?=.{1,253}$)(\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const FILE_RE = /^[\w.-]{1,120}$/;

function cleanDomains(list) {
  const out = [...new Set((Array.isArray(list) ? list : [list]).map((d) => String(d || '').trim().toLowerCase()).filter(Boolean))];
  if (!out.length) throw new HttpError(400, 'Enter at least one domain');
  for (const d of out) if (!DOMAIN_RE.test(d)) throw new HttpError(400, `"${d}" is not a valid domain name`);
  return out;
}

// ---------- reading the current setup ----------
async function layout(id) {
  const { stdout } = await exec(id, '[ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ] && grep -qs "sites-enabled" /etc/nginx/nginx.conf && echo debian || echo confd');
  return stdout.trim() === 'debian'
    ? { kind: 'debian', available: '/etc/nginx/sites-available', enabled: '/etc/nginx/sites-enabled' }
    : { kind: 'confd', available: '/etc/nginx/conf.d', enabled: '/etc/nginx/conf.d' };
}

function stripComments(text) {
  return text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');
}

export function parseSite(file, text) {
  const t = stripComments(text);
  const all = (re) => [...t.matchAll(re)].map((m) => m[1].trim());
  const names = [...new Set(all(/\bserver_name\s+([^;]+);/g).flatMap((s) => s.split(/\s+/)).filter((n) => n && n !== '_' && n !== '""'))];
  const listens = all(/\blisten\s+([^;]+);/g);
  const proxy = all(/\bproxy_pass\s+([^;]+);/g)[0] || null;
  const fastcgi = all(/\bfastcgi_pass\s+([^;]+);/g)[0] || null;
  const root = all(/\broot\s+([^;]+);/g)[0] || null;
  const cert = all(/\bssl_certificate\s+([^;]+);/g)[0] || null;
  const port = proxy ? (proxy.match(/:(\d+)/) || [])[1] || null : null;
  const isDefault = listens.some((l) => /default_server/.test(l)) || (!names.length && /server_name\s+_/.test(t));
  let type = 'static';
  if (proxy) type = 'proxy';
  else if (fastcgi) type = root && /\/public\/?$/.test(root.replace(/["']/g, '')) ? 'laravel' : 'php';
  return {
    file,
    names,
    type,
    port: port ? Number(port) : null,
    proxy,
    root: root ? root.replace(/["']/g, '') : null,
    fastcgi,
    ssl: listens.some((l) => /\b443\b|\bssl\b/.test(l)),
    cert: cert ? cert.replace(/["']/g, '') : null,
    managedByCertbot: /managed by Certbot/.test(text),
    isDefault,
  };
}

router.get('/domains', wrap(async (req, res) => {
  const id = req.params.id;
  const SEP = '@@@';
  const info = await exec(id, [
    'command -v nginx >/dev/null && (nginx -v 2>&1 | sed "s/.*nginx\\///")', `echo ${SEP}`,
    'systemctl is-active nginx 2>/dev/null', `echo ${SEP}`,
    'command -v certbot >/dev/null && (certbot --version 2>&1 | tail -1)', `echo ${SEP}`,
    'systemctl is-active certbot.timer snap.certbot.renew.timer 2>/dev/null | grep -m1 -x active', `echo ${SEP}`,
    'ls -1 /run/php/*.sock /var/run/php/*.sock /run/php-fpm/*.sock 2>/dev/null | sort -u', `echo ${SEP}`,
    'command -v apache2 httpd 2>/dev/null | head -1',
  ].join('; '));
  const [nginxV, nginxActive, certbotV, timer, sockets, apache] = info.stdout.split(SEP).map((s) => s.trim());
  const base = {
    nginx: { installed: !!nginxV, version: nginxV || null, active: nginxActive === 'active' },
    certbot: { installed: !!certbotV, version: certbotV ? certbotV.replace(/^certbot\s*/, '') : null, autoRenew: timer === 'active' },
    apache: !!apache,
    phpSockets: sockets ? sockets.split('\n').filter((s) => s.endsWith('.sock') && !/\*/.test(s)) : [],
    canRoot: canBeRoot(id),
    host: vault.getServer(id)?.host || null,
    sites: [],
  };
  if (!base.nginx.installed) return res.json(base);
  const lay = await layout(id);
  base.layout = lay.kind;

  // Read every site file (as root when possible; sites are normally world-readable anyway).
  const listCmd = lay.kind === 'debian'
    ? `cd ${lay.available} && for f in *; do [ -f "$f" ] || continue; en=no; for e in ${lay.enabled}/*; do [ "$(readlink -f "$e")" = "$(readlink -f "$f")" ] && en=yes; done; echo "@@FILE|$f|$en"; cat "$f"; echo; done`
    : `cd ${lay.available} && for f in *.conf *.conf.disabled; do [ -f "$f" ] || continue; case "$f" in *.disabled) en=no;; *) en=yes;; esac; echo "@@FILE|$f|$en"; cat "$f"; echo; done`;
  const { stdout } = canBeRoot(id) ? await runRoot(id, `${listCmd}; true`) : await exec(id, `${listCmd}; true`);
  const sites = stdout.split('@@FILE|').slice(1).map((chunk) => {
    const nl = chunk.indexOf('\n');
    const [file, enabled] = chunk.slice(0, nl).split('|');
    return { ...parseSite(file, chunk.slice(nl + 1)), enabled: enabled.trim() === 'yes', path: `${lay.available}/${file}` };
  });

  // Certificate expiry for every certificate in use.
  const certs = [...new Set(sites.map((s) => s.cert).filter(Boolean))];
  if (certs.length && canBeRoot(id)) {
    const out = await runRoot(id, `for c in ${certs.map(q).join(' ')}; do echo "$c|$(openssl x509 -enddate -noout -in "$c" 2>/dev/null | cut -d= -f2)|$(openssl x509 -issuer -noout -in "$c" 2>/dev/null | sed 's/.*O *= *\\([^,]*\\).*/\\1/')"; done; true`);
    const exp = {};
    for (const line of out.stdout.trim().split('\n')) {
      const [c, end, issuer] = line.split('|');
      if (end) exp[c] = { expires: new Date(end).toISOString(), issuer: issuer || null };
    }
    for (const s of sites) if (s.cert && exp[s.cert]) Object.assign(s, { certExpires: exp[s.cert].expires, certIssuer: exp[s.cert].issuer });
  }
  base.sites = sites.sort((a, b) => Number(a.isDefault) - Number(b.isDefault) || (a.names[0] || a.file).localeCompare(b.names[0] || b.file));
  res.json(base);
}));

// ---------- config templates ----------
const DOT_DENY = '    location ~ /\\.(?!well-known).* {\n        deny all;\n    }';

export function buildConfig(o) {
  const names = o.domains.join(' ');
  const head = [
    'server {',
    '    listen 80;',
    '    listen [::]:80;',
    `    server_name ${names};`,
    '',
    `    client_max_body_size ${o.maxBody || '20M'};`,
  ];
  let body;
  if (o.type === 'proxy') {
    body = [
      '',
      '    location / {',
      `        proxy_pass http://127.0.0.1:${o.port};`,
      '        proxy_http_version 1.1;',
      '        proxy_set_header Host $host;',
      '        proxy_set_header X-Real-IP $remote_addr;',
      '        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;',
      '        proxy_set_header X-Forwarded-Proto $scheme;',
      ...(o.websocket !== false ? [
        '        # WebSockets (socket.io etc.)',
        '        proxy_set_header Upgrade $http_upgrade;',
        "        proxy_set_header Connection 'upgrade';",
        '        proxy_cache_bypass $http_upgrade;',
      ] : []),
      '        proxy_read_timeout 120s;',
      '    }',
    ];
  } else if (o.type === 'laravel' || o.type === 'php') {
    const fpm = o.phpSocket.startsWith('/') ? `unix:${o.phpSocket}` : o.phpSocket;
    body = [
      `    root ${o.root};`,
      '    index index.php index.html;',
      '    charset utf-8;',
      '',
      '    add_header X-Frame-Options "SAMEORIGIN";',
      '    add_header X-Content-Type-Options "nosniff";',
      '',
      '    location / {',
      `        try_files $uri $uri/ ${o.type === 'laravel' ? '/index.php?$query_string' : '=404'};`,
      '    }',
      '',
      '    location = /favicon.ico { access_log off; log_not_found off; }',
      '    location = /robots.txt  { access_log off; log_not_found off; }',
      '',
      ...(o.type === 'laravel' ? ['    error_page 404 /index.php;', ''] : []),
      `    location ~ ${o.type === 'laravel' ? '^/index\\.php(/|$)' : '\\.php$'} {`,
      `        fastcgi_pass ${fpm};`,
      '        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;',
      '        include fastcgi_params;',
      '        fastcgi_hide_header X-Powered-By;',
      '    }',
      '',
      DOT_DENY,
    ];
  } else {
    body = [
      `    root ${o.root};`,
      '    index index.html index.htm;',
      '',
      '    location / {',
      `        try_files $uri $uri/ ${o.spa ? '/index.html' : '=404'};`,
      '    }',
      '',
      '    # Cache static assets',
      '    location ~* \\.(?:css|js|mjs|woff2?|ttf|svg|png|jpe?g|gif|webp|avif|ico)$ {',
      '        expires 30d;',
      '        access_log off;',
      '    }',
      '',
      DOT_DENY,
    ];
  }
  return [...head, ...body, '}', ''].join('\n');
}

function validateSite(b) {
  const o = {
    type: ['proxy', 'laravel', 'php', 'static'].includes(b.type) ? b.type : null,
    domains: cleanDomains(b.domains),
    maxBody: /^\d{1,4}[mMkKgG]$/.test(String(b.maxBody || '')) ? String(b.maxBody).toUpperCase() : '20M',
    websocket: b.websocket !== false,
    spa: !!b.spa,
  };
  if (!o.type) throw new HttpError(400, 'Choose what this domain should serve');
  if (o.type === 'proxy') {
    o.port = Number(b.port);
    if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new HttpError(400, 'Enter the port your app listens on (e.g. 3000)');
  } else {
    o.root = String(b.root || '').trim().replace(/\/+$/, '');
    if (!o.root.startsWith('/') || /[;{}\s'"]/.test(o.root)) throw new HttpError(400, 'Enter the folder to serve, e.g. /var/www/shop/public');
  }
  if (o.type === 'laravel' || o.type === 'php') {
    o.phpSocket = String(b.phpSocket || '').trim();
    if (!/^(\/[\w./-]+\.sock|127\.0\.0\.1:\d+)$/.test(o.phpSocket)) throw new HttpError(400, 'Choose the PHP-FPM socket');
  }
  return o;
}

router.post('/domains/preview', wrap(async (req, res) => {
  const o = validateSite(req.body || {});
  res.json({ config: buildConfig(o), file: `${o.domains[0].replace(/^\*\./, 'wildcard.')}.conf` });
}));

// Write a config, test it, enable it and reload; undo everything if the test fails.
export function applyScript(lay, file, content, stamp = Date.now()) {
  const path = `${lay.available}/${file}`;
  const link = lay.kind === 'debian' ? `${lay.enabled}/${file}` : null;
  const backup = `/tmp/.vpsp-nginx-${stamp}`;
  return [
    `if [ -e ${q(path)} ]; then cp -p ${q(path)} ${q(backup)}; fi`,
    `printf '%s' ${q(content)} > ${q(path)}`,
    link ? `ln -sfn ${q(path)} ${q(link)}` : 'true',
    'if ! out=$(nginx -t 2>&1); then',
    `  if [ -e ${q(backup)} ]; then mv -f ${q(backup)} ${q(path)}; else rm -f ${q(path)} ${link ? q(link) : ''}; fi`,
    '  echo "$out" >&2; exit 42',
    'fi',
    `rm -f ${q(backup)}`,
    'systemctl reload nginx 2>/dev/null || nginx -s reload',
  ].join('\n');
}

async function applyFile(id, lay, file, content) {
  try {
    await runRoot(id, applyScript(lay, file, content), { timeout: 60000 });
  } catch (err) {
    throw new HttpError(400, `Nginx rejected the configuration, so nothing was changed:\n${err.message}`, { code: 'NGINX_TEST_FAILED' });
  }
  return `${lay.available}/${file}`;
}

router.post('/domains/sites', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const o = validateSite(req.body || {});
  const lay = await layout(id);
  const file = `${o.domains[0].replace(/^\*\./, 'wildcard.')}.conf`;
  if (!FILE_RE.test(file)) throw new HttpError(400, 'Invalid domain');
  // Refuse duplicates: same file, or a domain already used by another enabled site.
  const used = await runRoot(id, `[ -e ${q(`${lay.available}/${file}`)} ] && echo EXISTS; grep -RlwsE ${q(`server_name[^;]*\\b(${o.domains.map((d) => d.replace(/[.*]/g, '\\$&')).join('|')})\\b`)} ${lay.enabled}/ 2>/dev/null | head -3; true`);
  if (used.stdout.includes('EXISTS') && !req.body.overwrite) throw new HttpError(409, `A site file ${file} already exists`, { code: 'EXISTS' });
  const clashes = used.stdout.split('\n').filter((l) => l.startsWith('/') && !l.endsWith(`/${file}`));
  if (clashes.length && !req.body.overwrite) throw new HttpError(409, `${o.domains.join(', ')} is already used in ${clashes.join(', ')}`, { code: 'EXISTS' });
  if (o.type !== 'proxy') {
    const dir = await runRoot(id, `[ -d ${q(o.root)} ] && echo ok; true`);
    if (!dir.stdout.includes('ok')) throw new HttpError(400, `Folder ${o.root} doesn't exist on the server`);
  }
  const path = await applyFile(id, lay, file, buildConfig(o));
  res.json({ ok: true, file, path });
}));

function siteFile(raw) {
  const f = String(raw || '');
  if (!FILE_RE.test(f)) throw new HttpError(400, 'Invalid site');
  return f;
}

router.post('/domains/sites/:file/:action', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const file = siteFile(req.params.file);
  const action = req.params.action;
  const lay = await layout(id);
  let change;
  let undo;
  if (lay.kind === 'debian') {
    const src = `${lay.available}/${file}`;
    const link = `${lay.enabled}/${file}`;
    if (action === 'enable') {
      change = `ln -sfn ${q(src)} ${q(link)}`;
      undo = `rm -f ${q(link)}`;
    } else if (action === 'disable') {
      change = `for e in ${lay.enabled}/*; do [ "$(readlink -f "$e")" = "$(readlink -f ${q(src)})" ] && rm -f "$e"; done; true`;
      undo = `ln -sfn ${q(src)} ${q(link)}`;
    }
  } else {
    const base = file.replace(/\.disabled$/, '');
    if (action === 'enable') {
      change = `mv -f ${q(`${lay.available}/${base}.disabled`)} ${q(`${lay.available}/${base}`)}`;
      undo = `mv -f ${q(`${lay.available}/${base}`)} ${q(`${lay.available}/${base}.disabled`)}`;
    } else if (action === 'disable') {
      change = `mv -f ${q(`${lay.available}/${base}`)} ${q(`${lay.available}/${base}.disabled`)}`;
      undo = `mv -f ${q(`${lay.available}/${base}.disabled`)} ${q(`${lay.available}/${base}`)}`;
    }
  }
  if (!change) throw new HttpError(400, 'Unknown action');
  try {
    await runRoot(id, `${change} && if ! out=$(nginx -t 2>&1); then ${undo}; echo "$out" >&2; exit 42; fi; systemctl reload nginx 2>/dev/null || nginx -s reload`);
  } catch (err) {
    throw new HttpError(400, `Nginx rejected the change, so it was undone:\n${err.message}`);
  }
  res.json({ ok: true });
}));

router.delete('/domains/sites/:file', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const file = siteFile(req.params.file);
  const lay = await layout(id);
  const src = `${lay.available}/${file}`;
  const backup = `/tmp/.vpsp-nginx-del-${Date.now()}`;
  const unlink = lay.kind === 'debian'
    ? `for e in ${lay.enabled}/*; do [ "$(readlink -f "$e")" = "$(readlink -f ${q(src)})" ] && rm -f "$e"; done; `
    : '';
  const certName = String(req.query.cert || '');
  if (certName && !/^[\w.-]+$/.test(certName)) throw new HttpError(400, 'Invalid certificate name');
  try {
    await runRoot(id, [
      `cp -p ${q(src)} ${q(backup)}`,
      `${unlink}rm -f ${q(src)}`,
      `if ! out=$(nginx -t 2>&1); then mv -f ${q(backup)} ${q(src)}; ${lay.kind === 'debian' ? `ln -sfn ${q(src)} ${q(`${lay.enabled}/${file}`)};` : ''} echo "$out" >&2; exit 42; fi`,
      `rm -f ${q(backup)}`,
      'systemctl reload nginx 2>/dev/null || nginx -s reload',
      certName ? `certbot delete --cert-name ${q(certName)} --non-interactive >/dev/null 2>&1 || true` : 'true',
    ].join('\n'));
  } catch (err) {
    throw new HttpError(400, `Couldn't remove the site — Nginx config check failed, nothing was changed:\n${err.message}`);
  }
  res.json({ ok: true });
}));

router.post('/domains/test', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  const r = await runRoot(id, 'nginx -t 2>&1; echo "EXIT:$?"').catch((e) => ({ stdout: e.message }));
  const ok = /EXIT:0/.test(r.stdout);
  res.json({ ok, output: r.stdout.replace(/EXIT:\d+\s*$/, '').trim() });
}));

router.post('/domains/reload', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  try {
    await runRoot(id, 'nginx -t 2>&1 && (systemctl reload nginx 2>/dev/null || nginx -s reload)');
  } catch (err) {
    throw new HttpError(400, `Nginx config has an error, so it was NOT reloaded (your sites keep running on the old config):\n${err.message}`);
  }
  res.json({ ok: true });
}));

const PKG = (pkgs) => [
  `if command -v apt-get >/dev/null; then DEBIAN_FRONTEND=noninteractive apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkgs.apt}`,
  `elif command -v dnf >/dev/null; then dnf install -y ${pkgs.dnf}`,
  `elif command -v yum >/dev/null; then yum install -y ${pkgs.dnf}`,
  'else echo "No supported package manager" >&2; exit 1; fi',
].join('; ');

router.post('/domains/install/:what', wrap(async (req, res) => {
  const id = req.params.id;
  needRoot(id);
  if (req.params.what === 'nginx') {
    await runRoot(id, `${PKG({ apt: 'nginx', dnf: 'nginx' })}; systemctl enable --now nginx`, { timeout: 600000 });
  } else if (req.params.what === 'certbot') {
    await runRoot(id, PKG({ apt: 'certbot python3-certbot-nginx', dnf: 'certbot python3-certbot-nginx' }), { timeout: 600000 });
  } else throw new HttpError(400, 'Unknown package');
  res.json({ ok: true });
}));

// The exact certbot command (built here so domains and email are validated).
router.post('/domains/ssl-command', wrap(async (req, res) => {
  const domains = cleanDomains(req.body?.domains);
  if (domains.some((d) => d.startsWith('*.'))) throw new HttpError(400, 'Wildcard certificates need DNS validation, which this button can’t do. Use the Terminal for those.');
  const email = String(req.body?.email || '').trim();
  if (!/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email)) throw new HttpError(400, 'Enter a valid email (Let’s Encrypt sends expiry warnings there)');
  const cmd = [
    'certbot --nginx --non-interactive --agree-tos',
    `-m ${q(email)}`,
    req.body?.redirect === false ? '--no-redirect' : '--redirect',
    '--keep-until-expiring',
    ...domains.map((d) => `-d ${q(d)}`),
  ].join(' ');
  res.json({ command: cmd });
}));

// Does the domain point at this server? Checked from your computer (no third-party service).
router.get('/domains/dns', wrap(async (req, res) => {
  const [domain] = cleanDomains(req.query.domain);
  const server = vault.getServer(req.params.id);
  let serverIps = [];
  if (server?.host) {
    if (net.isIP(server.host)) serverIps = [server.host];
    else serverIps = [...(await dns.resolve4(server.host).catch(() => [])), ...(await dns.resolve6(server.host).catch(() => []))];
  }
  const a = await dns.resolve4(domain).catch(() => []);
  const aaaa = await dns.resolve6(domain).catch(() => []);
  const all = [...a, ...aaaa];
  const pointsHere = all.some((ip) => serverIps.includes(ip));
  res.json({
    domain,
    a,
    aaaa,
    serverIps,
    status: !all.length ? 'none' : pointsHere && a.every((ip) => serverIps.includes(ip)) ? 'ok' : pointsHere ? 'partial' : 'elsewhere',
  });
}));

export default router;
