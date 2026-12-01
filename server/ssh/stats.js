// Collects live system stats from a server with a single SSH command and
// turns the raw /proc output into numbers for the dashboard.
import { exec } from './manager.js';

const SEP = '@@@';
const STATS_CMD = [
  'head -1 /proc/stat',
  'cat /proc/meminfo',
  'df -kP -x tmpfs -x devtmpfs -x squashfs -x overlay -x efivarfs 2>/dev/null',
  'cat /proc/uptime',
  'cat /proc/loadavg',
  'cat /proc/net/dev',
  'ps -eo pid,user,pcpu,pmem,rss,comm --sort=-pcpu 2>/dev/null | head -16',
].join(`; echo "${SEP}"; `);

const prev = new Map(); // serverId -> { cpu: {idle,total}, net: {rx,tx}, t }

function parseMeminfo(text) {
  const m = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/);
    if (match) m[match[1]] = Number(match[2]) * 1024;
  }
  const total = m.MemTotal || 0;
  const available = m.MemAvailable ?? (m.MemFree + (m.Buffers || 0) + (m.Cached || 0));
  return {
    total,
    used: total - available,
    available,
    swapTotal: m.SwapTotal || 0,
    swapUsed: (m.SwapTotal || 0) - (m.SwapFree || 0),
  };
}

function parseDisks(text) {
  return text
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 6 && p[0].startsWith('/'))
    .map((p) => ({
      filesystem: p[0],
      size: Number(p[1]) * 1024,
      used: Number(p[2]) * 1024,
      available: Number(p[3]) * 1024,
      mount: p.slice(5).join(' '),
    }));
}

function parseNet(text) {
  let rx = 0;
  let tx = 0;
  for (const line of text.split('\n').slice(2)) {
    const [iface, rest] = line.split(':');
    if (!rest || iface.trim() === 'lo') continue;
    const f = rest.trim().split(/\s+/).map(Number);
    rx += f[0];
    tx += f[8];
  }
  return { rx, tx };
}

function parseProcs(text) {
  return text
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length >= 6)
    .map((p) => ({
      pid: Number(p[0]),
      user: p[1],
      cpu: Number(p[2]),
      mem: Number(p[3]),
      rss: Number(p[4]) * 1024,
      command: p.slice(5).join(' '),
    }));
}

export async function collectStats(serverId) {
  const { stdout } = await exec(serverId, STATS_CMD, { timeout: 10000 });
  const [cpuLine = '', mem = '', df = '', uptime = '', load = '', net = '', ps = ''] = stdout.split(SEP).map((s) => s.trim());

  const cpuFields = cpuLine.split(/\s+/).slice(1).map(Number);
  const idle = (cpuFields[3] || 0) + (cpuFields[4] || 0);
  const total = cpuFields.reduce((a, b) => a + b, 0);
  const netNow = parseNet(net);
  const now = Date.now();
  const last = prev.get(serverId);

  let cpuPercent = null;
  let netRate = null;
  if (last) {
    const dTotal = total - last.cpu.total;
    const dIdle = idle - last.cpu.idle;
    cpuPercent = dTotal > 0 ? Math.max(0, Math.min(100, (1 - dIdle / dTotal) * 100)) : 0;
    const dt = (now - last.t) / 1000;
    if (dt > 0) {
      netRate = {
        rx: Math.max(0, (netNow.rx - last.net.rx) / dt),
        tx: Math.max(0, (netNow.tx - last.net.tx) / dt),
      };
    }
  }
  prev.set(serverId, { cpu: { idle, total }, net: netNow, t: now });

  const [l1, l5, l15] = load.split(/\s+/).map(Number);
  return {
    time: now,
    cpu: cpuPercent,
    memory: parseMeminfo(mem),
    disks: parseDisks(df),
    uptime: Number(uptime.split(/\s+/)[0]) || 0,
    load: [l1, l5, l15],
    net: netRate,
    netTotal: netNow,
    processes: parseProcs(ps),
  };
}

export function resetStats(serverId) {
  prev.delete(serverId);
}
