// Deploy history: the last 30 deploys per app, with full logs, encrypted with
// the vault key and kept in their own files (data/history/*.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_PATH, vault } from './vault.js';

const DIR = path.join(DATA_PATH, 'history');
const KEEP = 30;
const MAX_LOG = 300 * 1024;

const fileOf = (serverId, kind, key) => path.join(DIR, `${crypto.createHash('sha1').update(`${serverId}|${kind}|${key}`).digest('hex')}.json`);

function load(file) {
  if (!fs.existsSync(file)) return [];
  try {
    return vault.unseal(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return [];
  }
}

function save(file, list) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(vault.seal(list)), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function addHistory(serverId, kind, key, entry) {
  const file = fileOf(serverId, kind, key);
  const log = entry.log || '';
  const item = { ...entry, id: crypto.randomUUID(), log: log.length > MAX_LOG ? `…(earlier output trimmed)…\n${log.slice(-MAX_LOG)}` : log };
  // Newest first by deploy time (imported automatic runs can arrive late).
  save(file, [item, ...load(file)].sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, KEEP));
  return item.id;
}

export function listHistory(serverId, kind, key) {
  return load(fileOf(serverId, kind, key)).sort((a, b) => (b.at || 0) - (a.at || 0)).map(({ log, ...rest }) => rest);
}

export function getHistory(serverId, kind, key, id) {
  return load(fileOf(serverId, kind, key)).find((e) => e.id === id) || null;
}
