import { ShieldCheck, ShieldAlert, SquareTerminal } from 'lucide-react';
import { useServerStats } from '../../lib/stats.js';
import { duration, pct } from '../../lib/format.js';
import { StatusDot } from '../ui.jsx';

const ROOT = { root: 'root', password: 'sudo', nopasswd: 'sudo' };

function Stat({ label, value }) {
  const tone = value == null ? '' : value >= 90 ? 'text-bad' : value >= 75 ? 'text-warn' : '';
  return (
    <span className="flex items-center gap-1">
      <span className="text-faint">{label}</span>
      <span className={`tabular-nums ${tone}`}>{pct(value)}</span>
    </span>
  );
}

// Thin bar at the very bottom: connection + live usage of the open server.
export default function StatusBar({ server, active, dockOpen, onToggleDock }) {
  const connected = server.status === 'connected';
  const { stats } = useServerStats(server.id, active && connected);
  const mem = stats?.memory;
  const root = stats?.disks.find((d) => d.mount === '/') || stats?.disks[0];
  const sudo = server.info?.sudo;
  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 border-t border-line bg-sidebar px-3 text-[11.5px] text-muted">
      <span className="flex items-center gap-1.5">
        <StatusDot status={server.status} className="!size-1.5" />
        {connected ? 'Connected' : server.status === 'connecting' ? 'Connecting…' : server.status === 'error' ? 'Connection failed' : 'Not connected'}
      </span>
      <span className="truncate font-mono">{server.username}@{server.host}{server.port !== 22 ? `:${server.port}` : ''}</span>
      {server.info?.os && <span className="hidden truncate lg:inline">{server.info.os}</span>}
      {connected && sudo && (
        <span className={`hidden items-center gap-1 md:flex ${ROOT[sudo] ? '' : 'text-warn'}`} title="Root access">
          {ROOT[sudo] ? <ShieldCheck className="size-3" /> : <ShieldAlert className="size-3" />}
          {ROOT[sudo] ? `root via ${ROOT[sudo]}` : 'no root access'}
        </span>
      )}
      <span className="flex-1" />
      {connected && stats && (
        <>
          <Stat label="CPU" value={stats.cpu} />
          <Stat label="RAM" value={mem?.total ? (mem.used / mem.total) * 100 : null} />
          <Stat label="Disk" value={root ? (root.used / root.size) * 100 : null} />
          <span className="hidden tabular-nums sm:inline"><span className="text-faint">up</span> {duration(stats.uptime)}</span>
        </>
      )}
      {connected && (
        <button onClick={onToggleDock} className={`flex h-5 items-center gap-1 rounded px-1.5 transition hover:bg-panel-3 hover:text-fg ${dockOpen ? 'text-fg' : ''}`}>
          <SquareTerminal className="size-3" /> Terminal
        </button>
      )}
    </footer>
  );
}
