import { ArrowRight, KeyRound, Lock, Plus, Server, ShieldCheck, Terminal } from 'lucide-react';
import { useServerStats } from '../../lib/stats.js';
import { bytes, duration, level, pct } from '../../lib/format.js';
import { Badge, Button, ProgressBar, StatusDot } from '../ui.jsx';
import { ServerAvatar } from '../Sidebar.jsx';

const STATUS = {
  connected: ['Connected', 'ok'],
  connecting: ['Connecting…', 'warn'],
  error: ['Can’t connect', 'bad'],
  disconnected: ['Not connected', 'neutral'],
};

function Meter({ label, value, sub }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between text-[11px]">
        <span className="text-muted">{label}</span>
        <span className="font-medium tabular-nums">{pct(value)}</span>
      </div>
      <ProgressBar value={value} tone={value == null ? 'accent' : level(value)} />
      {sub && <div className="mt-1 text-[10.5px] text-faint tabular-nums">{sub}</div>}
    </div>
  );
}

function ServerCard({ server, onOpen }) {
  const connected = server.status === 'connected';
  const { stats } = useServerStats(server.id, connected);
  const [label, tone] = STATUS[server.status] || STATUS.disconnected;
  const mem = stats?.memory;
  const memPct = mem?.total ? (mem.used / mem.total) * 100 : null;
  const root = stats?.disks.find((d) => d.mount === '/') || stats?.disks[0];
  const diskPct = root ? (root.used / root.size) * 100 : null;

  return (
    <button onClick={onOpen} className="group flex flex-col rounded-xl border border-line bg-panel p-4 text-left shadow-sm transition hover:border-line-strong hover:shadow-md">
      <div className="flex items-start gap-3">
        <ServerAvatar server={server} size={36} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold tracking-tight">{server.name}</div>
          <div className="truncate font-mono text-[11.5px] text-muted">{server.username}@{server.host}{server.port !== 22 ? `:${server.port}` : ''}</div>
        </div>
        <Badge tone={tone}><StatusDot status={server.status} className="!size-1.5 !shadow-none" />{label}</Badge>
      </div>
      <div className="mt-4 min-h-[74px]">
        {connected ? (
          <div className="grid grid-cols-3 gap-3">
            <Meter label="CPU" value={stats?.cpu ?? null} sub={stats ? `load ${stats.load[0]?.toFixed(2)}` : '…'} />
            <Meter label="Memory" value={memPct} sub={mem ? `${bytes(mem.used, 1)} / ${bytes(mem.total, 0)}` : '…'} />
            <Meter label="Disk" value={diskPct} sub={root ? `${bytes(root.available, 0)} free` : '…'} />
          </div>
        ) : (
          <p className={`text-[12.5px] ${server.status === 'error' ? 'text-bad' : 'text-muted'}`}>
            {server.status === 'error' ? server.error : server.info?.os ? `${server.info.os} · last seen connected` : 'Open it to connect over SSH.'}
          </p>
        )}
      </div>
      <div className="mt-3 flex items-center gap-2 border-t border-line pt-3 text-[11.5px] text-muted">
        <span className="truncate">{server.info?.os || 'Linux server'}</span>
        {connected && stats && <span className="tabular-nums">· up {duration(stats.uptime)}</span>}
        <span className="flex-1" />
        <span className="flex items-center gap-1 font-medium text-fg opacity-0 transition group-hover:opacity-100">Open <ArrowRight className="size-3.5" /></span>
      </div>
    </button>
  );
}

export default function ServersHome({ servers, onOpen, onAdd }) {
  if (!servers.length) {
    return (
      <div className="flex h-full items-center justify-center overflow-y-auto p-8">
        <div className="w-full max-w-2xl">
          <div className="mb-6 flex size-12 items-center justify-center rounded-xl bg-accent text-accent-fg shadow-sm">
            <Server className="size-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Manage your servers without the terminal</h1>
          <p className="mt-2 max-w-xl text-[14px] text-muted">
            Connect any VPS over SSH — nothing is installed on it. Deploy Node and Laravel apps, add domains with free HTTPS, manage databases, files and updates from one place.
          </p>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {[
              [KeyRound, 'Add a server', 'IP address, user and password or SSH key.'],
              [ShieldCheck, 'Stays on this computer', 'Logins are encrypted with your master password.'],
              [Terminal, 'Terminal when you want it', 'A full shell is always one shortcut away.'],
            ].map(([Icon, t, d]) => (
              <div key={t} className="rounded-lg border border-line bg-panel p-3.5 shadow-sm">
                <Icon className="size-4 text-accent" />
                <div className="mt-2 text-[13px] font-medium">{t}</div>
                <div className="mt-0.5 text-[12px] text-muted">{d}</div>
              </div>
            ))}
          </div>
          <Button variant="primary" icon={Plus} className="mt-6" onClick={onAdd}>Add your first server</Button>
        </div>
      </div>
    );
  }

  const up = servers.filter((s) => s.status === 'connected').length;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-8 py-8">
        <div className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Servers</h1>
            <p className="mt-1 text-[13px] text-muted">{servers.length} server{servers.length === 1 ? '' : 's'} · {up} connected</p>
          </div>
          <Button variant="primary" icon={Plus} onClick={onAdd}>Add server</Button>
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {servers.map((s) => <ServerCard key={s.id} server={s} onOpen={() => onOpen(s.id)} />)}
          <button onClick={onAdd} className="flex min-h-[188px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong text-[13px] text-muted transition hover:border-accent hover:text-accent">
            <Plus className="size-5" /> Add a server
          </button>
        </div>
        <p className="mt-8 flex items-center gap-1.5 text-[12px] text-faint"><Lock className="size-3" /> Server logins are encrypted on this computer and never leave it.</p>
      </div>
    </div>
  );
}
