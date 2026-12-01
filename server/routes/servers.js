import { Router } from 'express';
import { vault } from '../storage/vault.js';
import * as ssh from '../ssh/manager.js';
import { resetStats } from '../ssh/stats.js';

const router = Router();

const SECRET_FIELDS = ['password', 'privateKey', 'passphrase', 'sudoPassword'];

// Never send secrets back to the browser.
function toPublic(s) {
  return {
    id: s.id,
    name: s.name,
    host: s.host,
    port: s.port,
    username: s.username,
    authType: s.authType,
    tags: s.tags || [],
    color: s.color || null,
    hasPassword: !!s.password,
    hasPrivateKey: !!s.privateKey,
    hasPassphrase: !!s.passphrase,
    hasSudoPassword: !!s.sudoPassword,
    hostKey: vault.getHostKey(s.id),
    createdAt: s.createdAt,
    ...ssh.publicStatus(s.id),
  };
}

function clean(body, { partial = false } = {}) {
  const out = {};
  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  if (!partial || body.name !== undefined) out.name = str(body.name).trim();
  if (!partial || body.host !== undefined) out.host = str(body.host).trim();
  if (!partial || body.port !== undefined) out.port = Number(body.port) || 22;
  if (!partial || body.username !== undefined) out.username = str(body.username).trim();
  if (!partial || body.authType !== undefined) out.authType = body.authType === 'key' ? 'key' : 'password';
  if (body.color !== undefined) out.color = body.color ? str(body.color) : null;
  // Secrets: on update, an empty value means "keep the saved one".
  for (const f of SECRET_FIELDS) {
    if (body[f] !== undefined && (!partial || body[f] !== '')) out[f] = str(body[f]);
  }
  return out;
}

function validate(s) {
  if (!s.host) return 'Host / IP is required';
  if (!s.username) return 'Username is required';
  if (s.port < 1 || s.port > 65535) return 'Port must be between 1 and 65535';
  if (s.authType === 'key' && !s.privateKey) return 'Private key is required';
  if (s.authType === 'password' && !s.password) return 'Password is required';
  return null;
}

router.get('/', (req, res) => {
  res.json(vault.listServers().map(toPublic));
});

router.post('/', (req, res) => {
  const data = clean(req.body || {});
  data.name ||= data.host;
  const error = validate(data);
  if (error) return res.status(400).json({ error });
  res.json(toPublic(vault.addServer(data)));
});

router.put('/:id', (req, res) => {
  const existing = vault.getServer(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Server not found' });
  const patch = clean(req.body || {}, { partial: true });
  const merged = { ...existing, ...patch };
  merged.name ||= merged.host;
  const error = validate(merged);
  if (error) return res.status(400).json({ error });
  // Connection details changed -> the live connection is stale.
  const changed = ['host', 'port', 'username', 'authType', ...SECRET_FIELDS].some((k) => patch[k] !== undefined && patch[k] !== existing[k]);
  if (changed) ssh.disconnect(existing.id);
  if (patch.host !== undefined && patch.host !== existing.host) vault.forgetHostKey(existing.id);
  res.json(toPublic(vault.updateServer(existing.id, merged)));
});

router.delete('/:id', (req, res) => {
  ssh.disconnect(req.params.id);
  vault.removeServer(req.params.id);
  res.json({ ok: true });
});

// Test with the form values (optionally falling back to the saved secrets).
router.post('/test', async (req, res) => {
  const body = req.body || {};
  const saved = body.id ? vault.getServer(body.id) : null;
  const data = { ...(saved || {}), ...clean(body, { partial: !!saved }) };
  const error = validate(data);
  if (error) return res.status(400).json({ error });
  try {
    const result = await ssh.testConnection(data, saved && data.host === saved.host ? vault.getHostKey(saved.id) : null);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message, code: err.code || null });
  }
});

router.post('/:id/connect', async (req, res) => {
  if (!vault.getServer(req.params.id)) return res.status(404).json({ error: 'Server not found' });
  try {
    res.json(await ssh.connect(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message, code: err.code || null, expected: err.expected, actual: err.actual });
  }
});

router.post('/:id/disconnect', (req, res) => {
  ssh.disconnect(req.params.id);
  resetStats(req.params.id);
  res.json({ ok: true });
});

// User accepted a changed host key.
router.post('/:id/forget-hostkey', (req, res) => {
  if (!vault.getServer(req.params.id)) return res.status(404).json({ error: 'Server not found' });
  vault.forgetHostKey(req.params.id);
  res.json({ ok: true });
});

export default router;
