// Session handling for the local app. Unlocking the vault creates an
// in-memory session token stored in an httpOnly, SameSite=Strict cookie.
import crypto from 'node:crypto';
import { parseCookie } from 'cookie';
import { vault } from './storage/vault.js';

export const COOKIE = 'vpsp_session';
const sessions = new Set();

export function createSession(res) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.add(token);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/' });
}

export function clearSessions(res) {
  sessions.clear();
  res?.clearCookie(COOKIE, { path: '/' });
}

export function isValidToken(token) {
  return !!token && sessions.has(token) && vault.isUnlocked();
}

export function tokenFromCookieHeader(header) {
  return header ? parseCookie(header)[COOKIE] : undefined;
}

export function requireAuth(req, res, next) {
  if (isValidToken(tokenFromCookieHeader(req.headers.cookie))) return next();
  res.status(401).json({ error: 'Locked', code: 'LOCKED' });
}

// Blocks requests from other websites and DNS-rebinding tricks: only
// localhost hosts/origins may talk to this app.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function hostname(value) {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}
export function isLocalRequest(headers) {
  if (!LOCAL_HOSTS.has(hostname(headers.host || ''))) return false;
  if (headers.origin && !LOCAL_HOSTS.has(hostname(headers.origin))) return false;
  return true;
}
export function localOnly(req, res, next) {
  if (isLocalRequest(req.headers)) return next();
  res.status(403).send('Forbidden');
}
