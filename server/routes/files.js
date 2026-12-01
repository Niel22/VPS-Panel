// File manager API.
// Normal mode: SFTP for browsing/reading/writing/transfers, shell commands
// (rm, cp, mv, chmod, chown, tar, zip) for bulk operations — all as your SSH user.
// Admin mode (?sudo=1 / { sudo: true }): the same operations run as root via
// sudo, for files your user can't touch (nginx configs, /var/www owned by root…).
import { Router } from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { asRoot, getClient, getSftp, q, run, runRoot } from '../ssh/manager.js';

const router = Router({ mergeParams: true });
const P = path.posix;
const MAX_EDIT_SIZE = 5 * 1024 * 1024;

// Paths that are never deleted, moved or chmod'ed in bulk by accident.
const PROTECTED = new Set([
  '/', '/bin', '/boot', '/dev', '/etc', '/home', '/lib', '/lib32', '/lib64', '/opt', '/proc', '/root', '/run',
  '/sbin', '/srv', '/sys', '/tmp', '/usr', '/var', '/var/www', '/var/lib', '/var/log', '/snap', '/mnt', '/media',
]);

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

function absPath(p, field = 'path') {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) throw new HttpError(400, `Invalid ${field}`);
  const n = P.normalize(p);
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
}

function paths(list) {
  if (!Array.isArray(list) || list.length === 0) throw new HttpError(400, 'Nothing selected');
  return list.map((p) => absPath(p));
}

function fileName(name) {
  if (typeof name !== 'string' || !name.trim() || name.includes('/') || name.includes('\0') || name === '.' || name === '..') {
    throw new HttpError(400, 'Invalid name');
  }
  return name;
}

function guard(list, action) {
  const bad = list.filter((p) => PROTECTED.has(p));
  if (bad.length) throw new HttpError(400, `Refusing to ${action} ${bad.join(', ')} — it's a core system folder.`);
}

const SFTP_ERRORS = { 2: 'No such file or folder', 3: 'Permission denied', 4: 'Operation failed', 8: 'Operation not supported' };
function sftpError(err) {
  if (err instanceof HttpError || err?.status) return err;
  const msg = SFTP_ERRORS[err?.code] || err?.message || 'SFTP error';
  return new HttpError(err?.code === 2 ? 404 : 400, msg, err?.code === 3 ? { code: 'EACCES' } : {});
}

const call = (sftp, method, ...args) =>
  new Promise((resolve, reject) => sftp[method](...args, (err, res) => (err ? reject(sftpError(err)) : resolve(res))));

function permString(mode) {
  const t = (mode & 0o170000) === 0o040000 ? 'd' : (mode & 0o170000) === 0o120000 ? 'l' : '-';
  const r = (bit, ch) => (mode & bit ? ch : '-');
  return t + r(0o400, 'r') + r(0o200, 'w') + r(0o100, 'x') + r(0o040, 'r') + r(0o020, 'w') + r(0o010, 'x') + r(0o004, 'r') + r(0o002, 'w') + r(0o001, 'x');
}

function kind(mode) {
  const t = mode & 0o170000;
  if (t === 0o040000) return 'dir';
  if (t === 0o120000) return 'link';
  if (t === 0o100000) return 'file';
  return 'other';
}

const wrap = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    const e = err instanceof HttpError ? err : sftpError(err);
    if (!e.code && /permission denied|operation not permitted/i.test(e.message)) e.code = 'EACCES';
    next(e);
  }
};

const sftpOf = (req) => getSftp(req.params.id);
const isAdmin = (req) => req.query.sudo === '1' || req.body?.sudo === true;
// Run a shell command as the SSH user, or as root in admin mode.
const sh = (req, cmd, opts) => (isAdmin(req) ? runRoot(req.params.id, cmd, opts) : run(req.params.id, cmd, opts));
const shOk = async (req, cmd) => sh(req, cmd).then(() => true, (err) => {
  if (err.code === 'NEEDS_ROOT') throw err;
  return false;
});
const exists = (req, p) => shOk(req, `[ -e ${q(p)} ] || [ -L ${q(p)} ]`);
const tmpPath = () => `/tmp/.vpsp-${crypto.randomBytes(8).toString('hex')}`;

async function statShell(req, p) {
  const { stdout } = await sh(req, `stat -c '%s %Y %F' -- ${q(p)}`);
  const m = stdout.trim().match(/^(\d+) (\d+) (.+)$/);
  if (!m) throw new HttpError(400, 'Could not read file info');
  return { size: Number(m[1]), mtime: Number(m[2]), type: m[3].startsWith('regular') ? 'file' : m[3] === 'directory' ? 'dir' : 'other' };
}

// ---------- browsing ----------
router.get('/home', wrap(async (req, res) => {
  const sftp = await sftpOf(req);
  res.json({ path: await call(sftp, 'realpath', '.') });
}));

const TYPE_BITS = { d: 0o040000, l: 0o120000, f: 0o100000 };
const TARGET = { d: 'dir', f: 'file', N: 'broken', L: 'broken' };

async function listAsRoot(req, dir) {
  const FIELDS = 9;
  const { stdout } = await runRoot(
    req.params.id,
    `cd -- ${q(dir)} && pwd -P && find . -mindepth 1 -maxdepth 1 -printf '%f\\0%y\\0%s\\0%m\\0%u\\0%g\\0%T@\\0%l\\0%Y\\0'`,
  );
  const nl = stdout.indexOf('\n');
  const real = stdout.slice(0, nl);
  const parts = stdout.slice(nl + 1).split('\0');
  const entries = [];
  for (let i = 0; i + FIELDS <= parts.length; i += FIELDS) {
    const [name, y, size, perm, owner, group, mtime, target, targetY] = parts.slice(i, i + FIELDS);
    const mode = (TYPE_BITS[y] || 0) | parseInt(perm, 8);
    const entry = {
      name,
      path: P.join(real, name),
      type: kind(mode),
      size: Number(size),
      mode: (mode & 0o7777).toString(8).padStart(3, '0'),
      perms: permString(mode),
      owner,
      group,
      mtime: Math.floor(Number(mtime)),
    };
    if (entry.type === 'link') {
      entry.target = target;
      entry.targetType = TARGET[targetY] || 'other';
    }
    entries.push(entry);
  }
  return { path: real, entries };
}

async function listSftp(req, dir) {
  const sftp = await sftpOf(req);
  const real = await call(sftp, 'realpath', dir);
  const list = await call(sftp, 'readdir', real);
  const entries = await Promise.all(list.map(async ({ filename, longname, attrs }) => {
    const parts = longname.trim().split(/\s+/);
    const full = P.join(real, filename);
    const entry = {
      name: filename,
      path: full,
      type: kind(attrs.mode),
      size: attrs.size,
      mode: (attrs.mode & 0o7777).toString(8).padStart(3, '0'),
      perms: permString(attrs.mode),
      owner: parts[2] || String(attrs.uid), // longname: perms links owner group size …
      group: parts[3] || String(attrs.gid),
      mtime: attrs.mtime,
    };
    if (entry.type === 'link') {
      entry.target = await call(sftp, 'readlink', full).catch(() => null);
      const st = await call(sftp, 'stat', full).catch(() => null);
      entry.targetType = st ? kind(st.mode) : 'broken';
    }
    return entry;
  }));
  return { path: real, entries };
}

router.get('/list', wrap(async (req, res) => {
  const dir = absPath(req.query.path || '/');
  const { path: real, entries } = isAdmin(req) ? await listAsRoot(req, dir) : await listSftp(req, dir);
  res.json({ path: real, parent: real === '/' ? null : P.dirname(real), entries });
}));

// ---------- editing ----------
router.get('/read', wrap(async (req, res) => {
  const file = absPath(req.query.path);
  let size;
  let mtime;
  let buf;
  if (isAdmin(req)) {
    const st = await statShell(req, file);
    if (st.type !== 'file') throw new HttpError(400, 'Not a regular file');
    ({ size, mtime } = st);
    if (size > MAX_EDIT_SIZE) throw new HttpError(413, `File is too large to edit here (${(size / 1048576).toFixed(1)} MB). Download it instead.`, { code: 'TOO_LARGE' });
    buf = (await runRoot(req.params.id, `cat -- ${q(file)}`)).stdoutBuffer;
  } else {
    const sftp = await sftpOf(req);
    const st = await call(sftp, 'stat', file);
    if (kind(st.mode) !== 'file') throw new HttpError(400, 'Not a regular file');
    ({ size, mtime } = st);
    if (size > MAX_EDIT_SIZE) throw new HttpError(413, `File is too large to edit here (${(size / 1048576).toFixed(1)} MB). Download it instead.`, { code: 'TOO_LARGE' });
    buf = await call(sftp, 'readFile', file);
  }
  if (buf.subarray(0, 8000).includes(0)) throw new HttpError(415, 'This looks like a binary file. Download it instead.', { code: 'BINARY' });
  res.json({ path: file, content: buf.toString('utf8'), size, mtime });
}));

// Write file content as root: upload to a private temp file, then copy it
// into place with `cat >` so the target keeps its owner and permissions.
async function writeAsRoot(req, target, source) {
  const sftp = await sftpOf(req);
  const tmp = tmpPath();
  try {
    if (Buffer.isBuffer(source)) await call(sftp, 'writeFile', tmp, source, { mode: 0o600 });
    else await pipeline(source, sftp.createWriteStream(tmp, { mode: 0o600 })).catch((err) => { throw sftpError(err); });
    await runRoot(req.params.id, `cat -- ${q(tmp)} > ${q(target)}`);
  } finally {
    await run(req.params.id, `rm -f -- ${q(tmp)}`).catch(() => {});
  }
}

router.put('/write', wrap(async (req, res) => {
  const { content, expectedMtime, force } = req.body || {};
  const file = absPath(req.body?.path);
  if (typeof content !== 'string') throw new HttpError(400, 'Missing content');
  const admin = isAdmin(req);
  const sftp = admin ? null : await sftpOf(req);
  const statNow = () => (admin ? statShell(req, file) : call(sftp, 'stat', file));
  const before = await statNow().catch(() => null);
  if (before && expectedMtime && before.mtime !== expectedMtime && !force) {
    throw new HttpError(409, 'This file was changed on the server since you opened it.', { code: 'CONFLICT' });
  }
  if (admin) await writeAsRoot(req, file, Buffer.from(content, 'utf8'));
  else await call(sftp, 'writeFile', file, Buffer.from(content, 'utf8'));
  const st = await statNow();
  res.json({ ok: true, size: st.size, mtime: st.mtime });
}));

// ---------- create / rename ----------
router.post('/mkdir', wrap(async (req, res) => {
  const target = P.join(absPath(req.body?.dir, 'folder'), fileName(req.body?.name));
  if (await exists(req, target)) throw new HttpError(409, 'Something with that name already exists');
  if (isAdmin(req)) await runRoot(req.params.id, `mkdir -- ${q(target)}`);
  else await call(await sftpOf(req), 'mkdir', target);
  res.json({ ok: true, path: target });
}));

router.post('/touch', wrap(async (req, res) => {
  const target = P.join(absPath(req.body?.dir, 'folder'), fileName(req.body?.name));
  if (await exists(req, target)) throw new HttpError(409, 'A file with that name already exists');
  if (isAdmin(req)) {
    await runRoot(req.params.id, `touch -- ${q(target)}`);
  } else {
    const sftp = await sftpOf(req);
    await call(sftp, 'close', await call(sftp, 'open', target, 'wx'));
  }
  res.json({ ok: true, path: target });
}));

router.post('/rename', wrap(async (req, res) => {
  const from = absPath(req.body?.path);
  guard([from], 'rename');
  const to = P.join(P.dirname(from), fileName(req.body?.name));
  if (await exists(req, to)) throw new HttpError(409, 'Something with that name already exists');
  if (isAdmin(req)) await runRoot(req.params.id, `mv -- ${q(from)} ${q(to)}`);
  else await call(await sftpOf(req), 'rename', from, to);
  res.json({ ok: true, path: to });
}));

// ---------- bulk operations (shell) ----------
router.post('/delete', wrap(async (req, res) => {
  const list = paths(req.body?.paths);
  guard(list, 'delete');
  await sh(req, `rm -rf -- ${list.map(q).join(' ')}`);
  res.json({ ok: true });
}));

for (const op of ['copy', 'move']) {
  router.post(`/${op}`, wrap(async (req, res) => {
    const list = paths(req.body?.paths);
    const dest = absPath(req.body?.dest, 'destination');
    if (op === 'move') guard(list, 'move');
    if (!(await shOk(req, `[ -d ${q(dest)} ]`))) throw new HttpError(400, 'Destination folder does not exist');
    if (list.some((p) => dest === p || dest.startsWith(p + '/'))) throw new HttpError(400, 'Cannot put a folder inside itself');
    if (list.every((p) => P.dirname(p) === dest)) throw new HttpError(400, 'Items are already in that folder');
    if (!req.body?.overwrite) {
      const existing = [];
      for (const p of list) if (await exists(req, P.join(dest, P.basename(p)))) existing.push(P.basename(p));
      if (existing.length) throw new HttpError(409, `Already exists in destination: ${existing.join(', ')}`, { code: 'EXISTS', names: existing });
    }
    const cmd = op === 'copy' ? 'cp -a -f' : 'mv -f';
    await sh(req, `${cmd} -- ${list.map(q).join(' ')} ${q(dest + '/')}`);
    res.json({ ok: true });
  }));
}

router.post('/chmod', wrap(async (req, res) => {
  const list = paths(req.body?.paths);
  const mode = String(req.body?.mode || '');
  if (!/^[0-7]{3,4}$/.test(mode)) throw new HttpError(400, 'Mode must be 3 or 4 octal digits, e.g. 755');
  if (req.body?.recursive) guard(list, 'recursively change permissions of');
  await sh(req, `chmod ${req.body?.recursive ? '-R ' : ''}${mode} -- ${list.map(q).join(' ')}`);
  res.json({ ok: true });
}));

router.post('/chown', wrap(async (req, res) => {
  const list = paths(req.body?.paths);
  const { owner = '', group = '', recursive } = req.body || {};
  const ok = (v) => v === '' || /^[a-zA-Z0-9._-]+$/.test(v);
  if (!ok(owner) || !ok(group) || (!owner && !group)) throw new HttpError(400, 'Enter a valid owner and/or group');
  if (recursive) guard(list, 'recursively change the owner of');
  const spec = group ? `${owner}:${group}` : owner;
  await sh(req, `chown ${recursive ? '-R ' : ''}${q(spec)} -- ${list.map(q).join(' ')}`);
  res.json({ ok: true });
}));

router.post('/du', wrap(async (req, res) => {
  const list = paths(req.body?.paths);
  const { stdout } = await sh(req, `du -sb -- ${list.map(q).join(' ')} 2>/dev/null || true`, { timeout: 120000 });
  const sizes = {};
  for (const line of stdout.trim().split('\n')) {
    const m = line.match(/^(\d+)\s+(.*)$/);
    if (m) sizes[m[2]] = Number(m[1]);
  }
  res.json({ sizes });
}));

// ---------- archives ----------
async function hasTool(id, tool) {
  const { stdout } = await run(id, `command -v ${tool} || true`);
  return !!stdout.trim();
}

router.post('/compress', wrap(async (req, res) => {
  const list = paths(req.body?.paths);
  const dir = P.dirname(list[0]);
  if (list.some((p) => P.dirname(p) !== dir)) throw new HttpError(400, 'Items must be in the same folder');
  const format = req.body?.format === 'zip' ? 'zip' : 'tar.gz';
  let name = fileName(req.body?.name || `archive.${format}`);
  if (!name.endsWith(`.${format}`)) name += `.${format}`;
  const names = list.map((p) => q(P.basename(p))).join(' ');
  if (format === 'zip') {
    if (!(await hasTool(req.params.id, 'zip'))) throw new HttpError(400, '`zip` is not installed on this server. Use .tar.gz instead (or install zip).');
    await sh(req, `cd ${q(dir)} && zip -r -q -y ${q(name)} -- ${names}`);
  } else {
    await sh(req, `tar -czf ${q(P.join(dir, name))} -C ${q(dir)} -- ${names}`);
  }
  res.json({ ok: true, path: P.join(dir, name) });
}));

const ARCHIVE = /\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2?|tar\.xz|txz|gz)$/i;

router.post('/extract', wrap(async (req, res) => {
  const file = absPath(req.body?.path);
  const dest = absPath(req.body?.dest || P.dirname(file), 'destination');
  const ext = (file.match(ARCHIVE) || [])[1]?.toLowerCase();
  if (!ext) throw new HttpError(400, 'Not a supported archive (.zip, .tar, .tar.gz, .tgz, .tar.bz2, .tar.xz, .gz)');
  await sh(req, `mkdir -p ${q(dest)}`);
  if (ext === 'zip') {
    if (!(await hasTool(req.params.id, 'unzip'))) throw new HttpError(400, '`unzip` is not installed on this server (apt install unzip).');
    await sh(req, `unzip -o -q ${q(file)} -d ${q(dest)}`);
  } else if (ext === 'gz') {
    await sh(req, `gunzip -c ${q(file)} > ${q(P.join(dest, P.basename(file).replace(/\.gz$/i, '')))}`);
  } else {
    await sh(req, `tar -xf ${q(file)} -C ${q(dest)}`);
  }
  res.json({ ok: true, dest });
}));

// ---------- transfers ----------
// Upload: raw request body streamed straight into the remote file.
router.post('/upload', wrap(async (req, res) => {
  const target = P.join(absPath(req.query.dir, 'folder'), fileName(req.query.name));
  if (isAdmin(req)) {
    await writeAsRoot(req, target, req);
  } else {
    const sftp = await sftpOf(req);
    await pipeline(req, sftp.createWriteStream(target)).catch((err) => {
      throw sftpError(err);
    });
  }
  res.json({ ok: true, path: target });
}));

// Download: one file → raw file. Folder or several items → .tar.gz built on the fly.
router.get('/download', wrap(async (req, res) => {
  const id = req.params.id;
  const admin = isAdmin(req);
  const list = paths([].concat(req.query.path || []));
  const asciiName = (n) => n.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  const disposition = (n) => `attachment; filename="${asciiName(n)}"; filename*=UTF-8''${encodeURIComponent(n)}`;

  const streamOut = (command, contentType, name, size) => {
    const { command: cmd, input } = admin ? asRoot(id, command) : { command, input: '' };
    getClient(id).exec(cmd, (err, stream) => {
      if (err) return res.status(500).json({ error: err.message });
      stream.end(input);
      res.setHeader('Content-Type', contentType);
      if (size != null) res.setHeader('Content-Length', size);
      res.setHeader('Content-Disposition', disposition(name));
      stream.stderr.resume();
      stream.pipe(res);
      res.on('close', () => stream.close());
    });
  };

  if (list.length === 1) {
    if (admin) {
      const st = await statShell(req, list[0]);
      if (st.type === 'file') return streamOut(`cat -- ${q(list[0])}`, 'application/octet-stream', P.basename(list[0]), st.size);
    } else {
      const sftp = await sftpOf(req);
      const st = await call(sftp, 'stat', list[0]);
      if (kind(st.mode) === 'file') {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', st.size);
        res.setHeader('Content-Disposition', disposition(P.basename(list[0])));
        await pipeline(sftp.createReadStream(list[0]), res).catch(() => res.destroy());
        return;
      }
    }
  }

  const dir = P.dirname(list[0]);
  if (list.some((p) => P.dirname(p) !== dir)) throw new HttpError(400, 'Items must be in the same folder');
  const base = list.length === 1 ? P.basename(list[0]) || 'root' : P.basename(dir) || 'files';
  streamOut(`tar -czf - -C ${q(dir)} -- ${list.map((p) => q(P.basename(p))).join(' ')}`, 'application/gzip', `${base}.tar.gz`);
}));

export default router;
