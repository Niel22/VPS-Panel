import { Router } from 'express';
import { vault } from '../storage/vault.js';
import { createSession, clearSessions, isValidToken, tokenFromCookieHeader } from '../auth.js';
import { disconnectAll } from '../ssh/manager.js';

const router = Router();
let failedAttempts = 0;

router.get('/status', (req, res) => {
  res.json({
    setup: vault.exists(),
    unlocked: isValidToken(tokenFromCookieHeader(req.headers.cookie)),
  });
});

router.post('/setup', async (req, res) => {
  const { password } = req.body || {};
  if (vault.exists()) return res.status(400).json({ error: 'Already set up' });
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Master password must be at least 8 characters' });
  }
  await vault.setup(password);
  createSession(res);
  res.json({ ok: true });
});

router.post('/unlock', async (req, res) => {
  const { password } = req.body || {};
  // slow down repeated guesses
  if (failedAttempts > 3) await new Promise((r) => setTimeout(r, Math.min(failedAttempts * 1000, 10000)));
  try {
    await vault.unlock(String(password || ''));
    failedAttempts = 0;
    createSession(res);
    res.json({ ok: true });
  } catch (err) {
    failedAttempts++;
    res.status(401).json({ error: err.message });
  }
});

router.post('/lock', (req, res) => {
  disconnectAll();
  vault.lock();
  clearSessions(res);
  res.json({ ok: true });
});

export default router;
