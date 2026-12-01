import { useEffect, useState } from 'react';
import { Activity, ArrowDown, ArrowUp, Clock, Cpu, HardDrive, Info, ListOrdered, MemoryStick, Network } from 'lucide-react';
import { getSocket } from '../lib/socket.js';
import { bytes, duration, level, pct, rate } from '../lib/format.js';
import { Card, ProgressBar, Sparkline } from './ui.jsx';

const HISTORY = 60; // points (2 minutes at 2s)

const TOOL_LABELS = {
  nginx: 'Nginx', apache2: 'Apache', httpd: 'Apache', node: 'Node.js', npm: 'npm', pm2: 'PM2', php: 'PHP',
  composer: 'Composer', mysql: 'MySQL', mariadb: 'MariaDB', psql: 'PostgreSQL', 'redis-server': 'Redis',
  docker: 'Docker', git: 'Git', ufw: 'UFW', supervisorctl: 'Supervisor', certbot: 'Certbot',
};

function Stat({ icon: Icon, label, value, sub, children }) {
  return (
    <Card>
      <div className="flex items-start justify-between pt-3.5">
        <div>
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
            <Icon className="size-3.5" /> {label}
          </div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
          {sub && <div className="mt-0.5 text-xs text-muted tabular-nums">{sub}</div>}
        </div>
      </div>
      <div className="mt-3">{children}</div>
    </Card>
  );
}

export default function Dashboard({ server, active }) {
  const [stats, setStats] = useState(null);
  const [history, setHistory] = useState({ cpu: [], mem: [], rx: [], tx: [] });
  const [error, setError] = useState('');
  const connected = server.status === 'connected';

  useEffect(() => {
    if (!active || !connected) return;
    const socket = getSocket();
    const onUpdate = ({ id, stats: s }) => {
      if (id !== server.id) return;
      setError('');
      setStats(s);
      setHistory((h) => {
        const push = (arr, v) => [...arr, v].slice(-HISTORY);
        return {
          cpu: s.cpu == null ? h.cpu : push(h.cpu, s.cpu),
          mem: push(h.mem, s.memory.total ? (s.memory.used / s.memory.total) * 100 : 0),
          rx: s.net ? push(h.rx, s.net.rx) : h.rx,
          tx: s.net ? push(h.tx, s.net.tx) : h.tx,
        };
      });
    };
    const onError = ({ id, error: e }) => id === server.id && setError(e);
    const subscribe = () => socket.emit('stats:subscribe', { id: server.id });
    socket.on('stats:update', onUpdate);
    socket.on('stats:error', onError);
    socket.on('connect', subscribe);
    subscribe();
    return () => {
      socket.emit('stats:unsubscribe', { id: server.id });
      socket.off('stats:update', onUpdate);
      socket.off('stats:error', onError);
      socket.off('connect', subscribe);
    };
  }, [active, connected, server.id]);

  const info = server.info;
  const mem = stats?.memory;
  const memPct = mem?.total ? (mem.used / mem.total) * 100 : null;
  const root = stats?.disks.find((d) => d.mount === '/') || stats?.disks[0];
  const rootPct = root ? (root.used / root.size) * 100 : null;
  const netMax = Math.max(1, ...history.rx, ...history.tx);

  return (
    <div className="space-y-4 p-5">
      {error && <div className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">Could not read stats: {error}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={Cpu} label="CPU" value={pct(stats?.cpu)} sub={`${info?.cpus ?? '—'} cores · load ${stats ? stats.load.map((l) => l?.toFixed(2)).join(' / ') : '—'}`}>
          <Sparkline data={history.cpu} max={100} color={`var(--${level(stats?.cpu) === 'ok' ? 'accent' : level(stats?.cpu)})`} />
        </Stat>
        <Stat icon={MemoryStick} label="Memory" value={pct(memPct)} sub={mem ? `${bytes(mem.used)} of ${bytes(mem.total)}` : '—'}>
          <Sparkline data={history.mem} max={100} color={`var(--${level(memPct) === 'ok' ? 'accent' : level(memPct)})`} />
        </Stat>
        <Stat icon={HardDrive} label="Disk (/)" value={pct(rootPct)} sub={root ? `${bytes(root.used)} of ${bytes(root.size)} · ${bytes(root.available)} free` : '—'}>
          <div className="flex h-10 items-end">
            <ProgressBar value={rootPct} tone={level(rootPct)} />
          </div>
        </Stat>
        <Stat
          icon={Network}
          label="Network"
          value={<span className="flex items-center gap-3 text-lg"><span className="flex items-center gap-1"><ArrowDown className="size-4 text-ok" />{rate(stats?.net?.rx)}</span></span>}
          sub={<span className="flex items-center gap-1"><ArrowUp className="size-3 text-accent" />{rate(stats?.net?.tx)} up</span>}
        >
          <div className="relative">
            <Sparkline data={history.rx} max={netMax} color="var(--ok)" />
            <div className="absolute inset-0"><Sparkline data={history.tx} max={netMax} color="var(--accent)" /></div>
          </div>
        </Stat>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="System" icon={Info}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">OS</dt><dd className="truncate">{info?.os || '—'}</dd>
            <dt className="text-muted">Hostname</dt><dd className="truncate font-mono text-xs leading-5">{info?.hostname || '—'}</dd>
            <dt className="text-muted">Kernel</dt><dd className="truncate font-mono text-xs leading-5">{info?.kernel || '—'}</dd>
            <dt className="text-muted">User</dt><dd>{info?.user || '—'}{info?.isRoot ? <span className="ml-2 rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-semibold text-warn">ROOT</span> : null}</dd>
            <dt className="flex items-center gap-1 text-muted"><Clock className="size-3.5" />Uptime</dt><dd>{duration(stats?.uptime)}</dd>
            <dt className="text-muted">Root access</dt>
            <dd className={['root', 'password', 'nopasswd'].includes(info?.sudo) ? '' : 'text-warn'}>
              {{ root: 'Logged in as root', password: 'Yes, via sudo', nopasswd: 'Yes, via sudo (no password)', 'needs-password': 'Add sudo password in settings', 'wrong-password': 'Sudo password is wrong', denied: 'No — user has no sudo rights', unavailable: 'No — sudo not installed' }[info?.sudo] || '—'}
            </dd>
            <dt className="text-muted">Swap</dt><dd>{mem?.swapTotal ? `${bytes(mem.swapUsed)} of ${bytes(mem.swapTotal)}` : 'None'}</dd>
          </dl>
          {info?.tools?.length > 0 && (
            <div className="mt-4">
              <div className="mb-2 text-xs font-medium text-muted">Installed</div>
              <div className="flex flex-wrap gap-1.5">
                {[...new Set(info.tools.map((t) => TOOL_LABELS[t] || t))].map((t) => (
                  <span key={t} className="rounded-md border border-line bg-panel-2 px-2 py-0.5 text-xs">{t}</span>
                ))}
              </div>
            </div>
          )}
        </Card>

        <Card title="Disks" icon={HardDrive} className="xl:col-span-2">
          <div className="space-y-3">
            {stats?.disks.length ? stats.disks.map((d) => {
              const p = (d.used / d.size) * 100;
              return (
                <div key={d.filesystem + d.mount}>
                  <div className="mb-1 flex justify-between gap-3 text-sm">
                    <span className="truncate"><span className="font-mono">{d.mount}</span> <span className="text-xs text-muted">{d.filesystem}</span></span>
                    <span className="shrink-0 text-muted tabular-nums">{bytes(d.used)} / {bytes(d.size)} · {pct(p)}</span>
                  </div>
                  <ProgressBar value={p} tone={level(p)} />
                </div>
              );
            }) : <div className="text-sm text-muted">{stats ? 'No disks found' : 'Loading…'}</div>}
          </div>
        </Card>
      </div>

      <Card title="Top processes" icon={ListOrdered} action={<span className="flex items-center gap-1 text-xs text-muted"><Activity className="size-3" />live</span>}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th className="py-2 pr-4 font-medium">PID</th>
                <th className="py-2 pr-4 font-medium">User</th>
                <th className="py-2 pr-4 font-medium">Command</th>
                <th className="py-2 pr-4 text-right font-medium">CPU</th>
                <th className="py-2 pr-4 text-right font-medium">Memory</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {stats?.processes.map((p) => (
                <tr key={p.pid} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5 pr-4 font-mono text-xs text-muted">{p.pid}</td>
                  <td className="py-1.5 pr-4">{p.user}</td>
                  <td className="max-w-[280px] truncate py-1.5 pr-4 font-mono text-xs">{p.command}</td>
                  <td className="py-1.5 pr-4 text-right">{p.cpu.toFixed(1)}%</td>
                  <td className="py-1.5 pr-4 text-right">{bytes(p.rss)} <span className="text-xs text-muted">({p.mem.toFixed(1)}%)</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!stats && <div className="py-4 text-sm text-muted">Loading…</div>}
        </div>
      </Card>
    </div>
  );
}
