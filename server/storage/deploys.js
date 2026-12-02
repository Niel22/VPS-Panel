// Saved deploy pipelines (steps + last result), per server, keyed by kind and
// app: e.g. node:shop-api, laravel:/var/www/shop. Kept in the encrypted vault.
import { vault } from './vault.js';

const keyOf = (kind, key) => `${kind}:${key}`;

export function getDeploy(serverId, kind, key) {
  const server = vault.getServer(serverId);
  if (!server) return null;
  const found = server.deploys?.[keyOf(kind, key)];
  if (found) return found;
  // Phase 4 stored Node deploys separately; read them if not migrated yet.
  if (kind === 'node' && server.nodeDeploys?.[key]) return server.nodeDeploys[key];
  return null;
}

export function saveDeploy(serverId, kind, key, { cwd, steps, runAs = null }) {
  const server = vault.getServer(serverId);
  if (!server) throw new Error('Server not found');
  const deploys = { ...(server.deploys || {}) };
  const prev = deploys[keyOf(kind, key)] || getDeploy(serverId, kind, key);
  deploys[keyOf(kind, key)] = { ...(prev || {}), cwd, steps, runAs, lastDeploy: prev?.lastDeploy || null };
  vault.updateServer(serverId, { deploys });
  return deploys[keyOf(kind, key)];
}

export function recordDeploy(serverId, kind, key, result) {
  const server = vault.getServer(serverId);
  const current = getDeploy(serverId, kind, key);
  if (!server || !current) return;
  const deploys = { ...(server.deploys || {}) };
  deploys[keyOf(kind, key)] = { ...current, lastDeploy: result };
  vault.updateServer(serverId, { deploys });
}

// Remove all saved deploys whose key matches (e.g. when a project is forgotten).
export function removeDeploy(serverId, kind, key) {
  const server = vault.getServer(serverId);
  if (!server?.deploys?.[keyOf(kind, key)]) return;
  const deploys = { ...server.deploys };
  delete deploys[keyOf(kind, key)];
  vault.updateServer(serverId, { deploys });
}

// Zero-downtime release settings (keep, shared paths, health check).
export function saveReleaseSettings(serverId, kind, key, settings) {
  const server = vault.getServer(serverId);
  if (!server) throw new Error('Server not found');
  const deploys = { ...(server.deploys || {}) };
  const prev = deploys[keyOf(kind, key)] || getDeploy(serverId, kind, key) || {};
  deploys[keyOf(kind, key)] = { ...prev, releases: { ...(prev.releases || {}), ...settings } };
  vault.updateServer(serverId, { deploys });
  return deploys[keyOf(kind, key)].releases;
}
