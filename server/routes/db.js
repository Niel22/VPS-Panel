// Databases: MySQL/MariaDB and PostgreSQL.
// SQL and passwords are always sent on stdin — never as command arguments —
// so they can't show up in the server's process list.
import { Router } from 'express';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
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

const IDENT = /^[A-Za-z0-9_]{1,63}$/;
const HOST = /^[\w.%:-]{1,255}$/;
function ident(v, what = 'name') {
  const s = String(v || '');
  if (!IDENT.test(s)) throw new HttpError(400, `Invalid ${what}: use letters, numbers and _ only (max 63)`);
  return s;
}
function password(v) {
  const s = String(v ?? '');
  if (s.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  if (/[\n\r\0]/.test(s)) throw new HttpError(400, 'Password cannot contain line breaks');
  return s;
}
const sqlStr = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`; // MySQL
const pgStr = (s) => `'${String(s).replace(/'/g, "''")}'`; // PostgreSQL (standard strings)

// Run as root when possible (needed for socket auth and /var/backups), else as you.
const best = (id, cmd, opts) => (canBeRoot(id) ? runRoot(id, cmd, opts) : run(id, cmd, opts));

// Feed `input` to a command through a private temp file (mode 600) instead of
// stdin after the sudo password — robust with every sudo implementation.
// build(redirect) must return a bash script; `redirect` is an `exec <file` line.
async function runWithInput(id, runner, build, input, opts = {}) {
  if (!input) return runner(id, `bash -c ${q(build(''))}`, opts);
  const sftp = await getSftp(id);
  const tmp = `/tmp/.vpsp-in-${crypto.randomBytes(8).toString('hex')}`;
  await new Promise((resolve, reject) => sftp.writeFile(tmp, Buffer.from(input, 'utf8'), { mode: 0o600 }, (e) => (e ? reject(e) : resolve())));
  try {
    return await runner(id, `bash -c ${q(build(`exec < ${q(tmp)}`))}`, opts);
  } finally {
    await run(id, `rm -f ${q(tmp)}`).catch(() => {});
  }
}

// Tab-separated output (mysql -B / psql -A -F tab) → rows.
export function parseTsv(text, unescape) {
  return text.split('\n').filter((l) => l.length).map((l) => l.split('\t').map(unescape));
}
export const myUnescape = (v) => (v === 'NULL' ? null : v.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', 0: '\0', '\\': '\\' })[c] ?? c));
const pgUnescape = (v) => (v === '\\N' ? null : v);

const SYSTEM_DBS = {
  mysql: new Set(['information_schema', 'mysql', 'performance_schema', 'sys']),
  postgres: new Set(['postgres']),
};

// ======================= MySQL / MariaDB =======================
const myAccessCache = new Map(); // serverId -> { at, access }

async function mysqlAccess(id) {
  const cached = myAccessCache.get(id);
  const connAt = connInfo(id)?.hostname; // reset cache when the connection changes
  if (cached && cached.conn === connAt && Date.now() - cached.at < 60000) return cached.access;
  let access;
  const has = await exec(id, 'command -v mysql || command -v mariadb');
  if (has.code !== 0) access = { mode: 'none' };
  else {
    if (canBeRoot(id)) {
      const t = await runRoot(id, 'mysql -N -B -e "SELECT 1" 2>&1').catch((e) => ({ stdout: e.message, failed: true }));
      if (!t.failed && t.stdout.trim() === '1') access = { mode: 'socket' };
    }
    if (!access) {
      const creds = vault.getServer(id)?.mysqlAdmin;
      if (creds) {
        const t = await mysqlRaw(id, { mode: 'creds', creds }, 'SELECT 1;', {}).catch((e) => ({ error: e.message }));
        access = t.error ? { mode: 'needs-creds', error: `Saved MySQL login failed: ${t.error}` } : { mode: 'creds', creds };
      } else access = { mode: 'needs-creds' };
    }
  }
  myAccessCache.set(id, { at: Date.now(), conn: connAt, access });
  return access;
}

// Shell prelude that defines $MYSQL / $MYSQLDUMP; in creds mode it reads the
// login from the first two stdin lines into a private temp file.
export function myPrelude(access) {
  const bin = 'MY=$(command -v mysql || command -v mariadb); DUMP=$(command -v mysqldump || command -v mariadb-dump)';
  if (access.mode === 'socket') return { script: `${bin}; MYSQL="$MY"; MYSQLDUMP="$DUMP"`, input: '' };
  const { user, password: pw } = access.creds;
  return {
    script: [
      bin,
      'IFS= read -r U; IFS= read -r PW',
      'F=$(mktemp); chmod 600 "$F"; trap \'rm -f "$F"\' EXIT',
      'printf \'[client]\\nuser=%s\\npassword="%s"\\n\' "$U" "$PW" > "$F"',
      'MYSQL="$MY --defaults-extra-file=$F"; MYSQLDUMP="$DUMP --defaults-extra-file=$F"',
    ].join('\n'),
    input: `${user}\n${pw.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}\n`,
  };
}

function myScript(id, access, body, input = '', opts = {}) {
  const pre = myPrelude(access);
  const runner = access.mode === 'socket' || canBeRoot(id) ? runRoot : run;
  return runWithInput(id, runner, (redirect) => `${redirect}\n${pre.script}\nset -o pipefail\n${body}`, pre.input + input, { timeout: 120000, ...opts });
}

function mysqlRaw(id, access, sql, { db = null, headers = false, timeout } = {}) {
  return myScript(id, access, `$MYSQL ${headers ? '' : '-N'} -B ${db ? q(db) : ''}`, sql, timeout ? { timeout } : {});
}

async function mysqlReady(id) {
  const access = await mysqlAccess(id);
  if (access.mode === 'none') throw new HttpError(400, 'MySQL/MariaDB is not installed');
  if (access.mode === 'needs-creds') throw new HttpError(403, access.error || 'Enter a MySQL admin login first', { code: 'NEEDS_DB_LOGIN' });
  return access;
}

const mysql = {
  async databases(id) {
    const a = await mysqlReady(id);
    const { stdout } = await mysqlRaw(id, a, `SELECT s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0), COUNT(t.TABLE_NAME)
      FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
      GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME ORDER BY s.SCHEMA_NAME;`);
    return parseTsv(stdout, myUnescape).map(([name, charset, size, tables]) => ({
      name, charset, size: Number(size), tables: Number(tables), system: SYSTEM_DBS.mysql.has(name),
    }));
  },
  async users(id) {
    const a = await mysqlReady(id);
    const SEP = '@@@';
    const { stdout } = await mysqlRaw(id, a, `SELECT User, Host, Super_priv FROM mysql.user ORDER BY User, Host; SELECT '${SEP}'; SELECT User, Host, Db FROM mysql.db;`);
    const [usersText, dbText = ''] = stdout.split(`${SEP}\n`);
    const access = parseTsv(dbText, myUnescape);
    return parseTsv(usersText, myUnescape).map(([user, host, sup]) => ({
      name: user,
      host,
      admin: sup === 'Y',
      databases: access.filter(([u, h]) => u === user && h === host).map(([, , d]) => d.replace(/\\_/g, '_')),
      system: ['mysql.sys', 'mysql.session', 'mysql.infoschema', 'debian-sys-maint', 'mariadb.sys'].includes(user),
    }));
  },
  async createDatabase(id, name, user) {
    const a = await mysqlReady(id);
    let sql = `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n`;
    if (user) {
      const u = `${sqlStr(user.name)}@${sqlStr(user.host)}`;
      if (user.create) sql += `CREATE USER ${u} IDENTIFIED BY ${sqlStr(user.password)};\n`;
      sql += `GRANT ALL PRIVILEGES ON \`${name}\`.* TO ${u};\nFLUSH PRIVILEGES;\n`;
    }
    await mysqlRaw(id, a, sql);
  },
  async dropDatabase(id, name) {
    await mysqlRaw(id, await mysqlReady(id), `DROP DATABASE \`${name}\`;`);
  },
  async createUser(id, { name, host, password: pw }) {
    await mysqlRaw(id, await mysqlReady(id), `CREATE USER ${sqlStr(name)}@${sqlStr(host)} IDENTIFIED BY ${sqlStr(pw)};`);
  },
  async dropUser(id, { name, host }) {
    await mysqlRaw(id, await mysqlReady(id), `DROP USER ${sqlStr(name)}@${sqlStr(host)};`);
  },
  async setPassword(id, { name, host, password: pw }) {
    await mysqlRaw(id, await mysqlReady(id), `ALTER USER ${sqlStr(name)}@${sqlStr(host)} IDENTIFIED BY ${sqlStr(pw)};`);
  },
  async grant(id, { name, host, db, revoke }) {
    const u = `${sqlStr(name)}@${sqlStr(host)}`;
    await mysqlRaw(id, await mysqlReady(id), revoke
      ? `REVOKE ALL PRIVILEGES ON \`${db}\`.* FROM ${u}; FLUSH PRIVILEGES;`
      : `GRANT ALL PRIVILEGES ON \`${db}\`.* TO ${u}; FLUSH PRIVILEGES;`);
  },
  async tables(id, db) {
    const a = await mysqlReady(id);
    const { stdout } = await mysqlRaw(id, a, `SELECT TABLE_NAME, COALESCE(TABLE_ROWS, 0), COALESCE(DATA_LENGTH + INDEX_LENGTH, 0), COALESCE(ENGINE, TABLE_TYPE)
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${sqlStr(db)} ORDER BY TABLE_NAME;`);
    return parseTsv(stdout, myUnescape).map(([name, rows, size, engine]) => ({ name, rows: Number(rows), size: Number(size), engine }));
  },
  async query(id, db, sql, limit) {
    const a = await mysqlReady(id);
    const r = await myScript(id, a, `{ $MYSQL -B ${db ? q(db) : ''}; echo "__RC:$?" >&2; } | head -n ${limit + 2}; true`, sql, { timeout: 60000 });
    return { stdout: r.stdout, stderr: r.stderr, unescape: myUnescape };
  },
  async backup(id, db, file) {
    const a = await mysqlReady(id);
    await myScript(id, a, `$MYSQLDUMP --single-transaction --quick --routines --triggers --events --default-character-set=utf8mb4 ${q(db)} | gzip > ${q(file)}`, '', { timeout: 3600000 });
  },
  async restore(id, db, file) {
    const a = await mysqlReady(id);
    const reader = file.endsWith('.gz') ? `gunzip -c ${q(file)}` : `cat ${q(file)}`;
    await myScript(id, a, `${reader} | $MYSQL ${q(db)}`, '', { timeout: 3600000 });
  },
};

// ======================= PostgreSQL =======================
function pgReady(id) {
  if (!canBeRoot(id)) throw new HttpError(403, 'Managing PostgreSQL needs root (it runs commands as the postgres user). Add your sudo password in the server settings.', { code: 'NEEDS_ROOT' });
}
const PSQL = 'runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -P footer=off -P null=\\\\N';
function pgRaw(id, sql, { db = null, headers = false, timeout = 120000 } = {}) {
  pgReady(id);
  return runWithInput(id, runRoot, (redirect) => `${redirect}\ncd /tmp && ${PSQL} -A -F "$(printf '\\t')" ${headers ? '' : '-t'} ${db ? `-d ${q(db)}` : ''}`, sql, { timeout });
}

const postgres = {
  async databases(id) {
    const { stdout } = await pgRaw(id, `SELECT d.datname, pg_encoding_to_char(d.encoding), pg_database_size(d.datname), r.rolname
      FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE NOT d.datistemplate ORDER BY d.datname;`);
    return parseTsv(stdout, pgUnescape).map(([name, charset, size, owner]) => ({
      name, charset, size: Number(size), owner, tables: null, system: SYSTEM_DBS.postgres.has(name),
    }));
  },
  async users(id) {
    const { stdout } = await pgRaw(id, `SELECT r.rolname, r.rolsuper, r.rolcanlogin,
      COALESCE((SELECT string_agg(d.datname, ',') FROM pg_database d WHERE d.datdba = r.oid AND NOT d.datistemplate), '')
      FROM pg_roles r WHERE r.rolname !~ '^pg_' ORDER BY r.rolname;`);
    return parseTsv(stdout, pgUnescape).map(([name, sup, login, owns]) => ({
      name, host: null, admin: sup === 't', canLogin: login === 't', databases: owns ? owns.split(',') : [], system: name === 'postgres',
    }));
  },
  async createDatabase(id, name, user) {
    let sql = '';
    if (user?.create) sql += `CREATE ROLE "${user.name}" LOGIN PASSWORD ${pgStr(user.password)};\n`;
    sql += `CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0${user ? ` OWNER "${user.name}"` : ''};\n`;
    await pgRaw(id, sql);
  },
  async dropDatabase(id, name) {
    await pgRaw(id, `DROP DATABASE "${name}" WITH (FORCE);`).catch(() => pgRaw(id, `DROP DATABASE "${name}";`));
  },
  async createUser(id, { name, password: pw }) {
    await pgRaw(id, `CREATE ROLE "${name}" LOGIN PASSWORD ${pgStr(pw)};`);
  },
  async dropUser(id, { name }) {
    await pgRaw(id, `DROP ROLE "${name}";`);
  },
  async setPassword(id, { name, password: pw }) {
    await pgRaw(id, `ALTER ROLE "${name}" PASSWORD ${pgStr(pw)};`);
  },
  async grant(id, { name, db, revoke }) {
    await pgRaw(id, revoke ? `REVOKE ALL PRIVILEGES ON DATABASE "${db}" FROM "${name}";` : `GRANT ALL PRIVILEGES ON DATABASE "${db}" TO "${name}";`);
    await pgRaw(id, revoke ? `REVOKE ALL ON SCHEMA public FROM "${name}";` : `GRANT ALL ON SCHEMA public TO "${name}";`, { db });
  },
  async tables(id, db) {
    const { stdout } = await pgRaw(id, `SELECT schemaname || '.' || relname, n_live_tup, pg_total_relation_size(relid), 'table'
      FROM pg_stat_user_tables ORDER BY schemaname, relname;`, { db });
    return parseTsv(stdout, pgUnescape).map(([name, rows, size, engine]) => ({ name, rows: Number(rows), size: Number(size), engine }));
  },
  async query(id, db, sql, limit) {
    pgReady(id);
    const r = await runWithInput(id, runRoot, (redirect) => `${redirect}\ncd /tmp && { ${PSQL} -A -F "$(printf '\\t')" ${db ? `-d ${q(db)}` : ''}; echo "__RC:$?" >&2; } | head -n ${limit + 2}; true`, sql, { timeout: 60000 });
    return { stdout: r.stdout, stderr: r.stderr, unescape: pgUnescape };
  },
  async backup(id, db, file) {
    pgReady(id);
    await runRoot(id, `bash -c ${q(`set -o pipefail; cd /tmp && runuser -u postgres -- pg_dump --clean --if-exists --no-owner --no-acl ${q(db)} | gzip > ${q(file)}`)}`, { timeout: 3600000 });
  },
  async restore(id, db, file) {
    pgReady(id);
    const reader = file.endsWith('.gz') ? `gunzip -c ${q(file)}` : `cat ${q(file)}`;
    await runRoot(id, `bash -c ${q(`set -o pipefail; cd /tmp && ${reader} | ${PSQL} -d ${q(db)} >/dev/null`)}`, { timeout: 3600000 });
  },
};

const ENGINES = { mysql, postgres };
function engineOf(req) {
  const e = ENGINES[req.params.engine];
  if (!e) throw new HttpError(404, 'Unknown database engine');
  return e;
}

// ======================= routes =======================
router.get('/db', wrap(async (req, res) => {
  const id = req.params.id;
  const SEP = '@@@';
  const { stdout } = await exec(id, [
    '(mysql --version || mariadb --version) 2>/dev/null | head -1', `echo ${SEP}`,
    'systemctl is-active mysql mariadb mysqld 2>/dev/null | grep -m1 -x active', `echo ${SEP}`,
    'psql --version 2>/dev/null | head -1', `echo ${SEP}`,
    'systemctl is-active postgresql 2>/dev/null',
  ].join('; '));
  const [myV, myActive, pgV, pgActive] = stdout.split(SEP).map((s) => s.trim());
  const engines = [];
  if (myV) {
    myAccessCache.delete(id);
    const access = await mysqlAccess(id);
    const m = myV.match(/(\d+\.\d+\.\d+)(-MariaDB)?/i) || [];
    engines.push({
      engine: 'mysql',
      flavor: /mariadb/i.test(myV) ? 'MariaDB' : 'MySQL',
      version: m[1] || myV,
      active: myActive === 'active',
      access: access.mode,
      error: access.error || null,
      savedLogin: vault.getServer(id)?.mysqlAdmin?.user || null,
    });
  }
  if (pgV) {
    engines.push({
      engine: 'postgres',
      flavor: 'PostgreSQL',
      version: (pgV.match(/(\d+(\.\d+)?)/) || [])[1] || pgV,
      active: pgActive === 'active',
      access: canBeRoot(id) ? 'root' : 'needs-root',
    });
  }
  res.json({ engines, canRoot: canBeRoot(id), backupDir: await backupDir(id) });
}));

router.put('/db/mysql/login', wrap(async (req, res) => {
  const id = req.params.id;
  const user = String(req.body?.user || '').trim();
  const pw = String(req.body?.password ?? '');
  if (!user || /[\n\r]/.test(user + pw)) throw new HttpError(400, 'Enter a user and password');
  const t = await mysqlRaw(id, { mode: 'creds', creds: { user, password: pw } }, 'SELECT 1;').catch((e) => ({ error: e.message }));
  if (t.error) throw new HttpError(400, `Login failed: ${t.error}`);
  vault.updateServer(id, { mysqlAdmin: { user, password: pw } });
  myAccessCache.delete(id);
  res.json({ ok: true });
}));

router.get('/db/:engine/databases', wrap(async (req, res) => res.json(await engineOf(req).databases(req.params.id))));
router.get('/db/:engine/users', wrap(async (req, res) => res.json(await engineOf(req).users(req.params.id))));

router.post('/db/:engine/databases', wrap(async (req, res) => {
  const e = engineOf(req);
  const name = ident(req.body?.name, 'database name');
  let user = null;
  if (req.body?.user) {
    const u = req.body.user;
    user = { name: ident(u.name, 'user name'), host: req.params.engine === 'mysql' ? String(u.host || 'localhost') : null, create: !!u.create };
    if (user.host && !HOST.test(user.host)) throw new HttpError(400, 'Invalid host');
    if (user.create) user.password = password(u.password);
  }
  await e.createDatabase(req.params.id, name, user);
  res.json({ ok: true });
}));

router.delete('/db/:engine/databases/:name', wrap(async (req, res) => {
  const name = ident(req.params.name, 'database name');
  if (SYSTEM_DBS[req.params.engine]?.has(name)) throw new HttpError(400, 'System databases can’t be deleted here');
  await engineOf(req).dropDatabase(req.params.id, name);
  res.json({ ok: true });
}));

function userBody(req, needPw) {
  const b = req.body || {};
  const host = req.params.engine === 'mysql' ? String(b.host || 'localhost') : null;
  if (host && !HOST.test(host)) throw new HttpError(400, 'Invalid host');
  return { name: ident(b.name, 'user name'), host, ...(needPw ? { password: password(b.password) } : {}) };
}

router.post('/db/:engine/users', wrap(async (req, res) => {
  await engineOf(req).createUser(req.params.id, userBody(req, true));
  res.json({ ok: true });
}));
router.post('/db/:engine/users/delete', wrap(async (req, res) => {
  const u = userBody(req, false);
  if (['root', 'postgres', 'debian-sys-maint', 'mysql.sys', 'mariadb.sys'].includes(u.name)) throw new HttpError(400, 'System users can’t be deleted here');
  await engineOf(req).dropUser(req.params.id, u);
  res.json({ ok: true });
}));
router.post('/db/:engine/users/password', wrap(async (req, res) => {
  await engineOf(req).setPassword(req.params.id, userBody(req, true));
  res.json({ ok: true });
}));
router.post('/db/:engine/grant', wrap(async (req, res) => {
  const u = userBody(req, false);
  await engineOf(req).grant(req.params.id, { ...u, db: ident(req.body?.db, 'database name'), revoke: !!req.body?.revoke });
  res.json({ ok: true });
}));

router.get('/db/:engine/tables', wrap(async (req, res) => {
  res.json(await engineOf(req).tables(req.params.id, ident(req.query.db, 'database name')));
}));

// SQL console. Results are capped so a huge SELECT can't flood the app.
router.post('/db/:engine/query', wrap(async (req, res) => {
  const db = req.body?.db ? ident(req.body.db, 'database name') : null;
  const sql = String(req.body?.sql || '').trim();
  if (!sql) throw new HttpError(400, 'Enter a SQL statement');
  const limit = 500;
  const t0 = Date.now();
  const { stdout, stderr, unescape } = await engineOf(req).query(req.params.id, db, sql.endsWith(';') ? sql : `${sql};`, limit);
  const rc = Number((stderr.match(/__RC:(\d+)/) || [])[1] ?? 0);
  const errText = stderr.replace(/__RC:\d+\s*/, '').trim();
  if (rc !== 0 && rc !== 141 && errText) throw new HttpError(400, errText);
  const lines = parseTsv(stdout, unescape);
  const columns = lines[0] || [];
  const rows = lines.slice(1, limit + 1);
  res.json({ columns, rows, truncated: lines.length > limit + 1, ms: Date.now() - t0, message: !columns.length ? (errText || 'Done (no rows returned)') : null });
}));

// ---------- backups ----------
async function backupDir(id) {
  if (canBeRoot(id)) return '/var/backups/vps-panel';
  const { stdout } = await exec(id, 'echo "$HOME"');
  return `${stdout.trim()}/db-backups`;
}

router.get('/db/backups', wrap(async (req, res) => {
  const id = req.params.id;
  const dir = await backupDir(id);
  const { stdout } = await best(id, `[ -d ${q(dir)} ] && for f in ${q(dir)}/*.sql ${q(dir)}/*.sql.gz; do [ -f "$f" ] && stat -c '%s|%Y|%n' "$f"; done; true`);
  const backups = stdout.trim().split('\n').filter(Boolean).map((l) => {
    const [size, mtime, path] = l.split('|');
    const file = path.split('/').pop();
    const m = file.match(/^(mysql|postgres)-(.+?)-\d{8}-\d{6}\.sql(\.gz)?$/);
    return { path, file, size: Number(size), mtime: Number(mtime), engine: m?.[1] || null, db: m?.[2] || null };
  }).sort((a, b) => b.mtime - a.mtime);
  res.json({ dir, backups });
}));

router.post('/db/:engine/backup', wrap(async (req, res) => {
  const id = req.params.id;
  const db = ident(req.body?.db, 'database name');
  const dir = await backupDir(id);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = `${dir}/${req.params.engine}-${db}-${stamp}.sql.gz`;
  await best(id, `mkdir -p ${q(dir)} && chmod 700 ${q(dir)}`);
  try {
    await engineOf(req).backup(id, db, file);
  } catch (err) {
    await best(id, `rm -f ${q(file)}`).catch(() => {});
    throw err;
  }
  const { stdout } = await best(id, `stat -c %s ${q(file)}`);
  res.json({ ok: true, path: file, size: Number(stdout.trim()) });
}));

function backupPath(dir, p) {
  const s = String(p || '');
  if (!s.startsWith(`${dir}/`) || s.includes('..') || !/\.sql(\.gz)?$/.test(s)) throw new HttpError(400, 'Invalid backup file');
  return s;
}

router.post('/db/:engine/restore', wrap(async (req, res) => {
  const id = req.params.id;
  const db = ident(req.body?.db, 'database name');
  const file = backupPath(await backupDir(id), req.body?.path);
  await engineOf(req).restore(id, db, file);
  res.json({ ok: true });
}));

router.delete('/db/backups', wrap(async (req, res) => {
  const id = req.params.id;
  const file = backupPath(await backupDir(id), req.query.path);
  await best(id, `rm -f ${q(file)}`);
  res.json({ ok: true });
}));

// Upload a .sql / .sql.gz into the backups folder (to restore from it).
router.post('/db/upload', wrap(async (req, res) => {
  const id = req.params.id;
  const name = String(req.query.name || '').replace(/[^\w.-]/g, '_');
  if (!/\.sql(\.gz)?$/i.test(name)) throw new HttpError(400, 'Upload a .sql or .sql.gz file');
  const dir = await backupDir(id);
  const target = `${dir}/upload-${name.replace(/\.(sql(\.gz)?)$/i, '')}-${Date.now()}.${/\.gz$/i.test(name) ? 'sql.gz' : 'sql'}`;
  const sftp = await getSftp(id);
  const tmp = `/tmp/.vpsp-dbup-${crypto.randomBytes(6).toString('hex')}`;
  await pipeline(req, sftp.createWriteStream(tmp, { mode: 0o600 }));
  try {
    await best(id, `mkdir -p ${q(dir)} && chmod 700 ${q(dir)} && cp ${q(tmp)} ${q(target)} && chmod 600 ${q(target)}`);
  } finally {
    await run(id, `rm -f ${q(tmp)}`).catch(() => {});
  }
  res.json({ ok: true, path: target });
}));

export default router;
