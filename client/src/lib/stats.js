// Shared live stats per server: one socket subscription however many
// components are watching, plus a rolling history for sparklines.
import { useEffect, useState } from 'react';
import { getSocket } from './socket.js';

const HISTORY = 60;
const store = new Map(); // serverId -> { count, stats, error, history, listeners:Set }
let wired = false;

function entry(id) {
  if (!store.has(id)) store.set(id, { count: 0, stats: null, error: '', history: { cpu: [], mem: [], rx: [], tx: [] }, listeners: new Set() });
  return store.get(id);
}

function wire() {
  if (wired) return;
  wired = true;
  const socket = getSocket();
  socket.on('stats:update', ({ id, stats }) => {
    const e = store.get(id);
    if (!e) return;
    const push = (arr, v) => [...arr, v].slice(-HISTORY);
    const h = e.history;
    e.history = {
      cpu: stats.cpu == null ? h.cpu : push(h.cpu, stats.cpu),
      mem: push(h.mem, stats.memory.total ? (stats.memory.used / stats.memory.total) * 100 : 0),
      rx: stats.net ? push(h.rx, stats.net.rx) : h.rx,
      tx: stats.net ? push(h.tx, stats.net.tx) : h.tx,
    };
    e.stats = stats;
    e.error = '';
    e.listeners.forEach((fn) => fn());
  });
  socket.on('stats:error', ({ id, error }) => {
    const e = store.get(id);
    if (!e) return;
    e.error = error;
    e.listeners.forEach((fn) => fn());
  });
  // Re-subscribe everything after a reconnect.
  socket.on('connect', () => {
    for (const [id, e] of store) if (e.count > 0) socket.emit('stats:subscribe', { id });
  });
}

export function resetStats(id) {
  const e = store.get(id);
  if (e) {
    e.stats = null;
    e.history = { cpu: [], mem: [], rx: [], tx: [] };
  }
}

export function useServerStats(serverId, enabled) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!enabled || !serverId) return;
    wire();
    const socket = getSocket();
    const e = entry(serverId);
    const fn = () => force((n) => n + 1);
    e.listeners.add(fn);
    if (e.count++ === 0) socket.emit('stats:subscribe', { id: serverId });
    return () => {
      e.listeners.delete(fn);
      if (--e.count === 0) socket.emit('stats:unsubscribe', { id: serverId });
    };
  }, [serverId, enabled]);
  const e = store.get(serverId);
  return { stats: e?.stats || null, history: e?.history || { cpu: [], mem: [], rx: [], tx: [] }, error: e?.error || '' };
}
