import { ArrowDown, ArrowUp, Cpu, HardDrive, Info, ListOrdered, MemoryStick, Network, Package } from 'lucide-react';
import { useServerStats } from '../lib/stats.js';
import { bytes, duration, level, pct, rate } from '../lib/format.js';
import { Badge, Card, ProgressBar, Sparkline, tableCls } from './ui.jsx';

const TOOL_LABELS = {
  nginx: 'Nginx', apache2: 'Apache', httpd: 'Apache', node: 'Node.js', npm: 'npm', pm2: 'PM2', php: 'PHP',
  composer: 'Composer', mysql: 'MySQL', mariadb: 'MariaDB', psql: 'PostgreSQL', 'redis-server': 'Redis',
  docker: 'Docker', git: 'Git', ufw: 'UFW', supervisorctl: 'Supervisor', certbot: 'Certbot', zip: 'zip', unzip: 'unzip',
};
const ROOT_TEXT = {
  root: ['Logged in as root', 'ok'], password: ['Yes — via sudo', 'ok'], nopasswd: ['Yes — via sudo (no password)', 'ok'],
  'needs-password': ['Add your sudo password in settings', 'warn'], 'wrong-password': ['Sudo password is wrong', 'bad'],
  denied: ['No — user can’t use sudo', 'warn'], unavailable: ['No — sudo not installed', 'warn'],
};
const toneColor = (p) => `var(--${level(p) === 'ok' ? 'accent' : level(p)})`;

function Tile({ icon: Icon, label, value, sub, children }) {
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-sm">
      <div className="px-4 pt-3.5">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted"><Icon className="size-3.5" /> {label}</div>
        <div className="mt-1.5 text-[26px] leading-none font-semibold tracking-tight tabular-nums">{value}</div>
        <div className="mt-1.5 truncate text-[12px] text-muted tabular-nums">{sub}</div>
      </div>
      <div className="mt-auto pt-3">{children}</div>
    </div>
  );
}

export default function Dashboard({ server, active }) {
  const connected = server.status === 'connected';
  const { stats, history, error } = useServerStats(server.id, active && connected);
  const info = server.info;
  const mem = stats?.memory;
  const memPct = mem?.total ? (mem.used / mem.total) * 100 : null;
  const root = stats?.disks.find((d) => d.mount === '/') || stats?.disks[0];
  const rootPct = root ? (root.used / root.size) * 100 : null;
  const netMax = Math.max(1, ...history.rx, ...history.tx);
  const [rootText, rootTone] = ROOT_TEXT[info?.sudo] || ['—', 'neutral'];

  return (
    <div className="mx-auto max-w-[1400px] space-y-5 p-6">
      {error && <div className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-[13px] text-warn">Could not read stats: {error}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={Cpu} label="CPU" value={pct(stats?.cpu)} sub={`${info?.cpus ?? '—'} cores · load ${stats ? stats.load.map((l) => l?.toFixed(2)).join('  ') : '—'}`}>
          <Sparkline data={history.cpu} max={100} color={toneColor(stats?.cpu)} height={44} />
        </Tile>
        <Tile icon={MemoryStick} label="Memory" value={pct(memPct)} sub={mem ? `${bytes(mem.used)} of ${bytes(mem.total)}` : '—'}>
          <Sparkline data={history.mem} max={100} color={toneColor(memPct)} height={44} />
        </Tile>
        <Tile icon={HardDrive} label="Disk  /" value={pct(rootPct)} sub={root ? `${bytes(root.available)} free of ${bytes(root.size)}` : '—'}>
          <div className="px-4 pb-4"><ProgressBar value={rootPct} tone={level(rootPct)} /></div>
        </Tile>
        <Tile
          icon={Network}
          label="Network"
          value={<span className="flex items-center gap-1 text-[22px]"><ArrowDown className="size-4 text-ok" />{rate(stats?.net?.rx)}</span>}
          sub={<span className="flex items-center gap-1"><ArrowUp className="size-3 text-accent" />{rate(stats?.net?.tx)} out</span>}
        >
          <div className="relative">
            <Sparkline data={history.rx} max={netMax} color="var(--ok)" height={44} />
            <div className="absolute inset-0"><Sparkline data={history.tx} max={netMax} color="var(--accent)" height={44} /></div>
          </div>
        </Tile>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <Card title="System" icon={Info}>
          <dl className="grid grid-cols-[110px_1fr] gap-y-2 text-[13px]">
            <dt className="text-muted">OS</dt><dd className="truncate">{info?.os || '—'}</dd>
            <dt className="text-muted">Hostname</dt><dd className="truncate font-mono text-[12px] leading-5">{info?.hostname || '—'}</dd>
            <dt className="text-muted">Kernel</dt><dd className="truncate font-mono text-[12px] leading-5">{info?.kernel || '—'}</dd>
            <dt className="text-muted">Logged in as</dt><dd className="flex items-center gap-2">{info?.user || '—'}{info?.isRoot && <Badge tone="warn">root</Badge>}</dd>
            <dt className="text-muted">Root access</dt><dd className={rootTone === 'ok' ? '' : rootTone === 'bad' ? 'text-bad' : 'text-warn'}>{rootText}</dd>
            <dt className="text-muted">Uptime</dt><dd>{duration(stats?.uptime)}</dd>
            <dt className="text-muted">Swap</dt><dd>{mem?.swapTotal ? `${bytes(mem.swapUsed)} of ${bytes(mem.swapTotal)}` : 'None'}</dd>
          </dl>
          {info?.tools?.length > 0 && (
            <div className="mt-4 border-t border-line pt-3">
              <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-muted"><Package className="size-3.5" /> Installed</div>
              <div className="flex flex-wrap gap-1.5">
                {[...new Set(info.tools.map((t) => TOOL_LABELS[t] || t))].map((t) => <Badge key={t}>{t}</Badge>)}
              </div>
            </div>
          )}
        </Card>

        <Card title="Disks" icon={HardDrive}>
          <div className="space-y-3.5">
            {stats?.disks.length ? stats.disks.map((d) => {
              const p = (d.used / d.size) * 100;
              return (
                <div key={d.filesystem + d.mount}>
                  <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
                    <span className="min-w-0 truncate"><span className="font-mono font-medium">{d.mount}</span> <span className="text-[11.5px] text-faint">{d.filesystem}</span></span>
                    <span className="shrink-0 text-[12px] text-muted tabular-nums">{bytes(d.used)} / {bytes(d.size)} <span className="ml-1 font-medium text-fg">{pct(p)}</span></span>
                  </div>
                  <ProgressBar value={p} tone={level(p)} />
                </div>
              );
            }) : <div className="text-[13px] text-muted">{stats ? 'No disks found' : 'Loading…'}</div>}
          </div>
        </Card>
      </div>

      <Card title="Top processes" icon={ListOrdered} padded={false}
        action={<span className="flex items-center gap-1.5 text-[11.5px] text-muted"><span className="size-1.5 animate-pulse rounded-full bg-ok" /> Live</span>}>
        <table className={tableCls.table}>
          <thead className={tableCls.thead}>
            <tr>
              <th className={`${tableCls.th} w-24`}>PID</th>
              <th className={`${tableCls.th} w-32`}>User</th>
              <th className={tableCls.th}>Command</th>
              <th className={`${tableCls.th} w-24 text-right`}>CPU</th>
              <th className={`${tableCls.th} w-40 text-right`}>Memory</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {stats?.processes.slice(0, 12).map((p) => (
              <tr key={p.pid} className={tableCls.tr}>
                <td className={`${tableCls.td} !h-9 font-mono text-[12px] text-muted`}>{p.pid}</td>
                <td className={`${tableCls.td} !h-9`}>{p.user}</td>
                <td className={`${tableCls.td} !h-9 max-w-[320px] truncate font-mono text-[12px]`}>{p.command}</td>
                <td className={`${tableCls.td} !h-9 text-right`}>{p.cpu.toFixed(1)}%</td>
                <td className={`${tableCls.td} !h-9 text-right`}>{bytes(p.rss)} <span className="text-[11.5px] text-faint">{p.mem.toFixed(1)}%</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!stats && <div className="px-4 py-4 text-[13px] text-muted">Loading…</div>}
      </Card>
    </div>
  );
}
