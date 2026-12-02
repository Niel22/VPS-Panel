// Keeps one live SSH connection per saved server and lets the rest of the
// app run commands / open shells over it.
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { Client } from 'ssh2';
import { vault } from '../storage/vault.js';

export const events = new EventEmitter(); // 'status' (serverId, status), 'closed' (serverId)

const conns = new Map(); // serverId -> { client, status, error, info, connectedAt }

export class HostKeyMismatchError extends Error {
  constructor(expected, actual) {
    super('The server\'s host key has changed since you last connected. This can mean the server was reinstalled — or that someone is intercepting the connection.');
    this.code = 'HOSTKEY_MISMATCH';
    this.expected = expected;
    this.actual = actual;
  }
}

function friendlyError(err) {
  if (err instanceof HostKeyMismatchError) return err;
  const msg = String(err?.message || err);
  const map = [
    [/ECONNREFUSED/, 'Connection refused — is SSH running on that port?'],
    [/ETIMEDOUT|Timed out while waiting for handshake/, 'Connection timed out — check the IP, port and firewall.'],
    [/ENOTFOUND|EAI_AGAIN/, 'Host not found — check the IP / hostname.'],
    [/EHOSTUNREACH|ENETUNREACH/, 'Host unreachable — check your network and the IP.'],
    [/All configured authentication methods failed/, 'Login failed — wrong username, password or key.'],
    [/Cannot parse privateKey|Unsupported key format/, 'Could not read the private key — check its format.'],
    [/Encrypted private OpenSSH key detected, but no passphrase/, 'This private key needs a passphrase.'],
    [/bad decrypt|Bad passphrase/i, 'Wrong passphrase for the private key.'],
  ];
  for (const [re, text] of map) if (re.test(msg)) {
    const e = new Error(text);
    e.code = err.code || 'SSH_ERROR';
    return e;
  }
  return err instanceof Error ? err : new Error(msg);
}

function buildConfig(server, { onHostKey }) {
  const cfg = {
    host: server.host,
    port: Number(server.port) || 22,
    username: server.username,
    readyTimeout: 20000,
    keepaliveInterval: 15000,
    keepaliveCountMax: 4,
    hostHash: 'sha256',
    // ssh2 gives a hex SHA256; show it the way OpenSSH does (base64, no padding).
    hostVerifier: (hex) => onHostKey(Buffer.from(hex, 'hex').toString('base64').replace(/=+$/, '')),
  };
  if (server.authType === 'key') {
    cfg.privateKey = server.privateKey;
    if (server.passphrase) cfg.passphrase = server.passphrase;
  } else {
    cfg.password = server.password;
    cfg.tryKeyboard = true; // some servers only allow keyboard-interactive password login
  }
  return cfg;
}

function openClient(server, onHostKey) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let hostKeyError = null;
    let settled = false;
    client.on('keyboard-interactive', (_name, _instr, _lang, prompts, finish) => {
      finish(prompts.map(() => server.password || ''));
    });
    client.once('ready', () => {
      settled = true;
      resolve(client);
    });
    client.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(friendlyError(hostKeyError || err));
    });
    try {
      client.connect(buildConfig(server, {
        onHostKey: (fp) => {
          try {
            return onHostKey(fp);
          } catch (e) {
            hostKeyError = e;
            return false;
          }
        },
      }));
    } catch (err) {
      settled = true;
      reject(friendlyError(err));
    }
  });
}

export function execOn(client, command, { timeout = 30000, input = '' } = {}) {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) return reject(err);
      stream.end(input); // send any input, then EOF so nothing waits on stdin
      const out = [];
      const err2 = [];
      const timer = setTimeout(() => {
        stream.close();
        reject(new Error(`Command timed out after ${timeout / 1000}s`));
      }, timeout);
      stream.on('data', (d) => out.push(d));
      stream.stderr.on('data', (d) => err2.push(d));
      stream.on('close', (code) => {
        clearTimeout(timer);
        const stdoutBuffer = Buffer.concat(out);
        resolve({ code, stdout: stdoutBuffer.toString('utf8'), stdoutBuffer, stderr: Buffer.concat(err2).toString('utf8') });
      });
    });
  });
}

const INFO_CMD = [
  'cat /etc/os-release 2>/dev/null',
  'echo "@@@"',
  'hostname',
  'echo "@@@"',
  'uname -srm',
  'echo "@@@"',
  'nproc 2>/dev/null',
  'echo "@@@"',
  'whoami',
  'echo "@@@"',
  'for t in nginx apache2 httpd node npm pm2 php composer mysql mariadb psql redis-server docker git ufw supervisorctl certbot zip unzip; do command -v $t >/dev/null 2>&1 && echo $t; done',
].join('; ');

// How this login can get root: 'root' | 'nopasswd' | 'password' | 'wrong-password' | 'denied' | 'needs-password' | 'unavailable'
async function detectSudo(client, server, user) {
  if (user === 'root') return 'root';
  const has = await execOn(client, 'command -v sudo', { timeout: 10000 });
  if (has.code !== 0) return 'unavailable';
  const nopw = await execOn(client, 'sudo -n true', { timeout: 10000 });
  if (nopw.code === 0) return 'nopasswd';
  const pw = sudoPasswordOf(server);
  if (!pw) return 'needs-password';
  const res = await execOn(client, "sudo -k -S -p '' -v", { timeout: 15000, input: pw + '\n' });
  if (res.code === 0) return 'password';
  if (/not in the sudoers|may not run sudo|not allowed|afraid I can't do that/i.test(res.stderr)) return 'denied'; // sudo + sudo-rs wording
  return 'wrong-password';
}

function sudoPasswordOf(server) {
  return server?.sudoPassword || (server?.authType === 'password' ? server.password : '') || '';
}

async function detectInfo(client, server) {
  const { stdout } = await execOn(client, INFO_CMD, { timeout: 15000 });
  const [osRel = '', hostname = '', kernel = '', cpus = '', user = '', tools = ''] = stdout.split('@@@').map((s) => s.trim());
  const os = {};
  for (const line of osRel.split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m) os[m[1]] = m[2].replace(/^"|"$/g, '');
  }
  return {
    os: os.PRETTY_NAME || os.NAME || 'Unknown Linux',
    osId: os.ID || '',
    osVersion: os.VERSION_ID || '',
    hostname,
    kernel,
    cpus: Number(cpus) || null,
    user,
    isRoot: user === 'root',
    tools: tools ? tools.split('\n').map((t) => t.trim()).filter(Boolean) : [],
    sudo: await detectSudo(client, server, user).catch(() => 'unavailable'),
    systemd: /systemd/.test((await execOn(client, 'ps -p 1 -o comm= 2>/dev/null', { timeout: 10000 }).catch(() => ({ stdout: '' }))).stdout),
  };
}

function setStatus(id, patch) {
  const c = conns.get(id) || {};
  const next = { ...c, ...patch };
  conns.set(id, next);
  events.emit('status', id, publicStatus(id));
}

export function publicStatus(id) {
  const c = conns.get(id);
  if (!c) return { status: 'disconnected' };
  return {
    status: c.status,
    error: c.error || null,
    errorCode: c.errorCode || null,
    fingerprint: c.fingerprint || null,
    info: c.info || null,
    connectedAt: c.connectedAt || null,
  };
}

export function allStatuses() {
  const out = {};
  for (const id of conns.keys()) out[id] = publicStatus(id);
  return out;
}

export async function connect(id) {
  const server = vault.getServer(id);
  if (!server) throw new Error('Server not found');
  const existing = conns.get(id);
  if (existing?.status === 'connected') return publicStatus(id);
  if (existing?.status === 'connecting') return existing.pending;

  const pending = (async () => {
    let seenFingerprint = null;
    try {
      const client = await openClient(server, (fp) => {
        seenFingerprint = fp;
        const known = vault.getHostKey(id);
        if (!known) {
          vault.setHostKey(id, fp); // trust on first use, like `ssh` does
          return true;
        }
        if (known !== fp) throw new HostKeyMismatchError(known, fp);
        return true;
      });
      client.on('close', () => {
        const c = conns.get(id);
        if (c?.client === client) {
          setStatus(id, { status: 'disconnected', client: null, info: c.info });
          events.emit('closed', id);
        }
      });
      client.on('error', () => {}); // handled through 'close'
      const info = await detectInfo(client, server).catch(() => null);
      setStatus(id, { status: 'connected', client, info, error: null, errorCode: null, fingerprint: seenFingerprint, connectedAt: Date.now(), pending: null });
      return publicStatus(id);
    } catch (err) {
      setStatus(id, { status: 'error', client: null, error: err.message, errorCode: err.code || null, fingerprint: err.actual || seenFingerprint, pending: null });
      throw err;
    }
  })();

  setStatus(id, { status: 'connecting', error: null, errorCode: null, pending });
  return pending;
}

export function disconnect(id) {
  const c = conns.get(id);
  if (c?.client) {
    const client = c.client;
    setStatus(id, { status: 'disconnected', client: null });
    events.emit('closed', id);
    client.end();
  } else {
    conns.delete(id);
    events.emit('status', id, { status: 'disconnected' });
  }
}

export function disconnectAll() {
  for (const id of [...conns.keys()]) disconnect(id);
}

export function getClient(id) {
  const c = conns.get(id);
  if (!c || c.status !== 'connected' || !c.client) {
    const e = new Error('Not connected to this server');
    e.status = 409;
    throw e;
  }
  return c.client;
}

export async function exec(id, command, opts) {
  return execOn(getClient(id), command, opts);
}

// Try a connection without saving anything (used by "Test connection").
export async function testConnection(server, knownFingerprint = null) {
  let fingerprint = null;
  const client = await openClient(server, (fp) => {
    fingerprint = fp;
    if (knownFingerprint && knownFingerprint !== fp) throw new HostKeyMismatchError(knownFingerprint, fp);
    return true;
  });
  try {
    const info = await detectInfo(client, server).catch(() => null);
    return { ok: true, fingerprint, info };
  } finally {
    client.end();
  }
}

// One SFTP session per live connection, opened on first use.
export function getSftp(id) {
  const client = getClient(id);
  const c = conns.get(id);
  if (c.sftp && c.sftpFor === client) return c.sftp;
  c.sftpFor = client;
  c.sftp = new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) {
        c.sftp = null;
        return reject(err);
      }
      sftp.on('close', () => {
        if (c.sftpFor === client) c.sftp = null;
      });
      resolve(sftp);
    });
  });
  return c.sftp;
}

// Safe single-quoting for shell arguments.
export const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Run a command and throw a readable error when it fails.
export async function run(id, command, opts = {}) {
  const res = await exec(id, command, { timeout: 10 * 60 * 1000, ...opts });
  if (res.code !== 0) {
    const msg = (res.stderr || res.stdout || `Command failed (exit ${res.code})`).trim().split('\n').slice(-3).join('\n');
    const e = new Error(msg);
    e.status = 400;
    throw e;
  }
  return res;
}

// ---------- root access ----------
export const connInfo = (id) => conns.get(id)?.info || null;
export const canBeRoot = (id) => ['root', 'nopasswd', 'password'].includes(conns.get(id)?.info?.sudo);

const SUDO_HELP = {
  'needs-password': 'This needs root access. Add your sudo password in the server settings (pencil icon).',
  'wrong-password': 'This needs root access, but the sudo password is wrong. Fix it in the server settings.',
  denied: 'This needs root access, but your user is not allowed to use sudo on this server.',
  unavailable: 'This needs root access, but sudo is not installed and you are not logged in as root.',
};

// Wrap a shell command so it runs as root. The sudo password goes in via
// stdin; `-k` makes sudo always read it, so it never leaks into the command.
export function asRoot(id, command) {
  const c = conns.get(id);
  const mode = c?.info?.sudo;
  if (mode === 'root') return { command, input: '' };
  if (mode === 'nopasswd') return { command: `sudo -n sh -c ${q(command)}`, input: '' };
  if (mode === 'password') {
    return { command: `sudo -k -S -p '' sh -c ${q(command)}`, input: sudoPasswordOf(vault.getServer(id)) + '\n' };
  }
  const e = new Error(SUDO_HELP[mode] || 'This needs root access.');
  e.status = 403;
  e.code = 'NEEDS_ROOT';
  throw e;
}

export async function runRoot(id, command, opts = {}) {
  const wrapped = asRoot(id, command);
  return run(id, wrapped.command, { ...opts, input: wrapped.input + (opts.input || '') });
}

// Long-running command (tail -f, journalctl -f) streamed back chunk by chunk.
// stop() closes stdin; the wrapper then kills the command on the server.
export function streamCommand(id, command, { root = false, follow = true, onData, onEnd }) {
  const client = getClient(id);
  const watched = follow ? `${command} & p=$!; cat >/dev/null; kill $p 2>/dev/null; wait $p 2>/dev/null` : command;
  const { command: cmd, input } = root ? asRoot(id, watched) : { command: `sh -c ${q(watched)}`, input: '' };
  let stream = null;
  let stopped = false;
  client.exec(cmd, (err, s) => {
    if (err) {
      onData?.(`\n[error] ${err.message}\n`);
      return onEnd?.(1);
    }
    stream = s;
    if (input) s.write(input);
    if (stopped) s.end();
    if (!follow) s.end();
    const out = new StringDecoder('utf8');
    const errOut = new StringDecoder('utf8');
    s.on('data', (d) => onData?.(out.write(d)));
    s.stderr.on('data', (d) => onData?.(errOut.write(d)));
    s.on('close', (code) => onEnd?.(code));
  });
  return {
    stop() {
      stopped = true;
      if (stream) {
        stream.end();
        setTimeout(() => stream.close(), 2000);
      }
    },
  };
}

// Run a command as a specific user: directly if it's you, via root + runuser
// otherwise (falls back to your own user when root isn't available).
export async function runAs(id, user, command, opts = {}) {
  const me = conns.get(id)?.info?.user;
  if (!user || user === me || !canBeRoot(id)) return run(id, command, opts);
  return runRoot(id, `runuser -u ${q(user)} -- env HOME="$(getent passwd ${q(user)} | cut -d: -f6)" bash -c ${q(command)}`, opts);
}
