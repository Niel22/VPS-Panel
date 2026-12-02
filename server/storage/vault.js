// Encrypted local storage for saved servers and trusted host keys.
// Everything is encrypted with AES-256-GCM using a key derived (scrypt)
// from the master password. The key only lives in memory while unlocked.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = path.resolve(process.env.VPS_PANEL_DATA || path.join(process.cwd(), 'data'));
const VAULT_FILE = path.join(DATA_DIR, 'vault.json');
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

let key = null; // Buffer while unlocked
let state = null; // { servers: [], knownHosts: {} }

function deriveKey(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, SCRYPT, (err, k) => (err ? reject(err) : resolve(k)));
  });
}

function encrypt(obj, k) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

function decrypt(blob, k) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(blob.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
  const out = Buffer.concat([decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]);
  return JSON.parse(out.toString('utf8'));
}

function readFile() {
  if (!fs.existsSync(VAULT_FILE)) return null;
  return JSON.parse(fs.readFileSync(VAULT_FILE, 'utf8'));
}

function persist() {
  if (!key || !state) throw new Error('Vault is locked');
  const file = readFile();
  const out = { version: 1, salt: file.salt, ...encrypt(state, key) };
  const tmp = VAULT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  fs.renameSync(tmp, VAULT_FILE);
}

export const DATA_PATH = DATA_DIR;

export const vault = {
  exists: () => fs.existsSync(VAULT_FILE),

  // Encrypt/decrypt other data (deploy history) with the same key.
  seal(obj) {
    if (!key) throw new Error('Vault is locked');
    return encrypt(obj, key);
  },
  unseal(blob) {
    if (!key) throw new Error('Vault is locked');
    return decrypt(blob, key);
  },
  isUnlocked: () => key !== null,

  async setup(password) {
    if (this.exists()) throw new Error('Vault already exists');
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    const salt = crypto.randomBytes(16);
    key = await deriveKey(password, salt);
    state = { servers: [], knownHosts: {} };
    const out = { version: 1, salt: salt.toString('base64'), ...encrypt(state, key) };
    fs.writeFileSync(VAULT_FILE, JSON.stringify(out), { mode: 0o600 });
  },

  async unlock(password) {
    const file = readFile();
    if (!file) throw new Error('No vault yet');
    const k = await deriveKey(password, Buffer.from(file.salt, 'base64'));
    try {
      state = decrypt(file, k);
    } catch {
      throw new Error('Wrong master password');
    }
    state.servers ||= [];
    state.knownHosts ||= {};
    key = k;
  },

  lock() {
    key = null;
    state = null;
  },

  // ---- servers ----
  listServers() {
    return state.servers;
  },
  getServer(id) {
    return state.servers.find((s) => s.id === id) || null;
  },
  addServer(server) {
    const s = { ...server, id: crypto.randomUUID(), createdAt: Date.now() };
    state.servers.push(s);
    persist();
    return s;
  },
  updateServer(id, patch) {
    const s = this.getServer(id);
    if (!s) return null;
    Object.assign(s, patch, { id });
    persist();
    return s;
  },
  removeServer(id) {
    state.servers = state.servers.filter((s) => s.id !== id);
    delete state.knownHosts[id];
    persist();
  },

  // ---- trusted host keys (per saved server) ----
  getHostKey(id) {
    return state.knownHosts[id] || null;
  },
  setHostKey(id, fingerprint) {
    state.knownHosts[id] = fingerprint;
    persist();
  },
  forgetHostKey(id) {
    delete state.knownHosts[id];
    persist();
  },
};
