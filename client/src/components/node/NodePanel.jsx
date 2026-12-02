import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Download, FileCog, FolderOpen, Info, Loader2, MoreHorizontal, Play, Plus, Power, RefreshCw, Rocket,
  RotateCw, Save, ScrollText, Square, Trash2, X, Zap, Hexagon,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bus } from '../../lib/nav.js';
import { bytes, duration } from '../../lib/format.js';
import { Button, EmptyState } from '../ui.jsx';
import { ConfirmModal, ContextMenu, toast } from '../dialogs.jsx';
import LogViewer from '../system/LogViewer.jsx';
import DeployPanel from './DeployPanel.jsx';
import NewAppModal from './NewAppModal.jsx';

// PM2 lists one entry per instance; show one row per app name.
function groupApps(list) {
  const map = new Map();
  for (const a of list) {
    if (!map.has(a.name)) map.set(a.name, { ...a, instances: [], cpu: 0, memory: 0, restarts: 0 });
    const g = map.get(a.name);
    g.instances.push(a);
    g.cpu += a.cpu;
    g.memory += a.memory;
    g.restarts += a.restarts;
  }
  return [...map.values()].map((g) => {
    const statuses = new Set(g.instances.map((i) => i.status));
    g.status = statuses.size === 1 ? [...statuses][0] : statuses.has('errored') ? 'errored' : 'partial';
    g.uptime = g.instances.map((i) => i.uptime).filter(Boolean).sort()[0] || null;
    return g;
  });
}

const STATUS = {
  online: ['Online', 'bg-ok', 'text-ok'],
  stopped: ['Stopped', 'bg-muted/40', 'text-muted'],
  stopping: ['Stopping…', 'bg-warn animate-pulse', 'text-warn'],
  launching: ['Starting…', 'bg-warn animate-pulse', 'text-warn'],
  errored: ['Crashed', 'bg-bad', 'text-bad'],
  partial: ['Partly online', 'bg-warn', 'text-warn'],
};

function AppDrawer({ server, app, onClose, onOpenFiles, onChanged }) {
  const [tab, setTab] = useState('logs');
  const [stream, setStream] = useState('out');
  const tabs = [['logs', 'Logs', ScrollText], ['deploy', 'Deploy', Rocket], ['info', 'Details', Info]];
  const logPath = stream === 'out' ? app.outLog : app.errLog;
  const rows = [
    ['Folder', app.cwd],
    ['Runs', `${app.script}${app.args ? ` ${app.args}` : ''}`],
    ['Interpreter', app.interpreter],
    ['Mode', app.mode === 'cluster' ? `cluster × ${app.instances.length}` : 'fork (single process)'],
    ['Node version', app.nodeVersion],
    ['App version', app.version || '—'],
    ['Port (PORT env)', app.port || '—'],
    ['Memory limit', app.maxMemory ? bytes(app.maxMemory) : 'none'],
    ['Watch & restart on change', app.watch ? 'yes' : 'no'],
    ['PM2 ids', app.instances.map((i) => i.id).join(', ')],
    ['Output log', app.outLog],
    ['Error log', app.errLog],
  ];
  return (
    <div className="flex h-full flex-col border-l border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{app.name}</div>
          <div className="truncate font-mono text-xs text-muted">{app.cwd}</div>
        </div>
        <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => onOpenFiles(app.cwd)}>Files</Button>
        <Button size="sm" variant="ghost" icon={FileCog} onClick={() => onOpenFiles(app.cwd, `${app.cwd}/.env`)}>.env</Button>
        <Button size="icon" variant="ghost" icon={X} onClick={onClose} />
      </div>
      <nav className="flex gap-1 border-b border-line px-3">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} onClick={() => setTab(id)} className={`-mb-px flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm font-medium ${tab === id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}>
            <Icon className="size-3.5" /> {label}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1">
        {tab === 'logs' && (
          <div className="flex h-full flex-col gap-2 p-3">
            <div className="flex gap-1 self-start rounded-lg border border-line bg-panel-2 p-0.5">
              {[['out', 'Output'], ['err', 'Errors']].map(([id, label]) => (
                <button key={id} onClick={() => setStream(id)} className={`rounded-md px-2.5 py-1 text-xs font-medium ${stream === id ? 'bg-panel shadow-sm' : 'text-muted'}`}>{label}</button>
              ))}
            </div>
            <div className="min-h-0 flex-1">
              {logPath ? (
                <LogViewer key={logPath} serverId={server.id} source={{ type: 'file', path: logPath }} title={logPath} compact
                  downloadUrl={`/api/servers/${server.id}/logs/download?path=${encodeURIComponent(logPath)}`} />
              ) : <div className="text-sm text-muted">No log file.</div>}
            </div>
          </div>
        )}
        {tab === 'deploy' && (
          <div className="h-full overflow-y-auto">
            <DeployPanel
              server={server}
              name={app.name}
              getUrl={`/api/servers/${server.id}/node/deploy-config?app=${encodeURIComponent(app.name)}&cwd=${encodeURIComponent(app.cwd)}`}
              putUrl={`/api/servers/${server.id}/node/deploy-config`}
              putExtra={{ app: app.name }}
              record={{ kind: 'node', key: app.name }}
              onDeployed={onChanged}
            />
          </div>
        )}
        {tab === 'info' && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 p-4 text-sm">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="font-mono text-xs leading-5 break-all">{v || '—'}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

export default function NodePanel({ server, active, onOpenFiles }) {
  const base = `/api/servers/${server.id}/node`;
  const [info, setInfo] = useState(null);
  const [apps, setApps] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState({});
  const [selected, setSelected] = useState(null);
  const [menu, setMenu] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [newDir, setNewDir] = useState(null);
  const [globalBusy, setGlobalBusy] = useState('');
  const connected = server.status === 'connected';

  const loadOverview = useCallback(async () => {
    try {
      const d = await api.get(`${base}/overview`);
      setInfo(d);
      setApps(d.apps);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [base]);

  const loadApps = useCallback(async () => {
    try {
      setApps(await api.get(`${base}/apps`));
    } catch { /* keep last list */ }
  }, [base]);

  useEffect(() => {
    if (!active || !connected) return;
    if (!info) loadOverview();
    const t = setInterval(() => info?.pm2 && loadApps(), 3000);
    return () => clearInterval(t);
  }, [active, connected, info, loadOverview, loadApps]);

  // The repo wizard asks us to start a freshly cloned app.
  useEffect(() => {
    const on = (e) => {
      if (e.detail?.id !== server.id) return;
      setNewDir(e.detail.dir);
      setShowNew(true);
    };
    bus.addEventListener('node:new-app', on);
    return () => bus.removeEventListener('node:new-app', on);
  }, [server.id]);

  const grouped = useMemo(() => groupApps(apps), [apps]);
  const current = grouped.find((g) => g.name === selected);

  async function act(name, action) {
    setBusy((b) => ({ ...b, [name]: action }));
    try {
      const r = await api.post(`${base}/apps/${encodeURIComponent(name)}/${action}`);
      setApps(r.apps || []);
      toast.success(`${name}: ${{ restart: 'restarted', reload: 'reloaded', stop: 'stopped', start: 'started', delete: 'removed from PM2', reset: 'counters reset' }[action]}`);
      if (action === 'delete' && selected === name) setSelected(null);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy((b) => {
        const n = { ...b };
        delete n[name];
        return n;
      });
    }
  }

  async function pm2Action(action, label) {
    setGlobalBusy(action);
    try {
      await api.post(`${base}/pm2/${action}`);
      toast.success(label);
      loadOverview();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGlobalBusy('');
    }
  }

  async function installPm2() {
    setGlobalBusy('install');
    try {
      await api.post(`${base}/install-pm2`);
      toast.success('PM2 installed');
      await loadOverview();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGlobalBusy('');
    }
  }

  if (!info) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted">
        {error ? <div className="text-center"><p className="mb-3">{error}</p><Button icon={RefreshCw} onClick={loadOverview}>Try again</Button></div> : <Loader2 className="size-5 animate-spin" />}
      </div>
    );
  }

  if (!info.node) {
    return (
      <EmptyState icon={Hexagon} title={`Node.js isn't installed for ${info.user}`} className="h-full"
        action={<Button icon={RefreshCw} onClick={loadOverview}>Check again</Button>}>
        Install it from Maintenance → Install software. If you use nvm, make sure it's installed for this user.
      </EmptyState>
    );
  }

  const failing = grouped.filter((g) => g.status === 'errored' || g.instances.some((i) => i.unstableRestarts > 0));

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="rounded-md bg-ok/15 px-2 py-0.5 font-medium text-ok">Node {info.node}</span>
            {info.npm && <span className="rounded-md bg-panel-2 px-2 py-0.5">npm {info.npm}</span>}
            {info.pm2 && <span className="rounded-md bg-panel-2 px-2 py-0.5">PM2 {info.pm2}</span>}
            {info.nvm && <span className="rounded-md bg-panel-2 px-2 py-0.5">nvm</span>}
            {info.tools.filter((t) => t !== 'git').map((t) => <span key={t} className="rounded-md bg-panel-2 px-2 py-0.5">{t}</span>)}
            <span className="text-muted">as {info.user}</span>
          </div>
          <span className="flex-1" />
          {info.pm2 && (
            <>
              {info.startup ? (
                <span className="flex items-center gap-1 text-xs text-ok"><Power className="size-3.5" /> Apps start on boot</span>
              ) : (
                <Button size="sm" icon={Power} loading={globalBusy === 'startup'} onClick={() => pm2Action('startup', 'Your apps will now start automatically when the server reboots')} title="Run pm2 startup + pm2 save">Start apps on boot</Button>
              )}
              <Button size="sm" variant="ghost" icon={Save} loading={globalBusy === 'save'} onClick={() => pm2Action('save', 'Process list saved')} title="pm2 save — remember the current apps for reboot">Save list</Button>
              <Button size="sm" variant="ghost" icon={RotateCw} loading={globalBusy === 'restart-all'} disabled={!grouped.length} onClick={() => setConfirm({ kind: 'restart-all' })}>Restart all</Button>
              <Button size="sm" variant="primary" icon={Plus} onClick={() => setShowNew(true)}>New app</Button>
            </>
          )}
        </div>

        {!info.pm2 ? (
          <EmptyState icon={Hexagon} title="PM2 isn't installed" className="flex-1"
            action={<Button variant="primary" icon={Download} loading={globalBusy === 'install'} onClick={installPm2}>Install PM2</Button>}>
            PM2 keeps your Node apps running, restarts them if they crash, and starts them again when the server reboots.
          </EmptyState>
        ) : (
          <>
            {failing.length > 0 && (
              <div className="flex items-center gap-2 border-b border-bad/30 bg-bad/10 px-4 py-2 text-sm text-bad">
                <AlertTriangle className="size-4" />
                {failing.map((f) => f.name).join(', ')} {failing.length > 1 ? 'are' : 'is'} crashing or restarting repeatedly — open it and check the Errors log.
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-panel text-xs text-muted">
                  <tr className="border-b border-line text-left">
                    <th className="py-2 pl-4 font-medium">App</th>
                    <th className="w-28 py-2 font-medium">Status</th>
                    <th className="w-20 py-2 text-right font-medium">CPU</th>
                    <th className="w-24 py-2 text-right font-medium">Memory</th>
                    <th className="w-24 py-2 pl-4 font-medium">Uptime</th>
                    <th className="w-20 py-2 text-right font-medium">Restarts</th>
                    <th className="w-64 py-2 pr-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.map((g) => {
                    const [label, dot, text] = STATUS[g.status] || [g.status, 'bg-muted/40', 'text-muted'];
                    const b = busy[g.name];
                    const online = g.status === 'online' || g.status === 'partial';
                    return (
                      <tr key={g.name} onClick={() => setSelected(g.name)} className={`cursor-pointer border-b border-line/50 ${selected === g.name ? 'bg-accent/10' : 'hover:bg-panel-2/60'}`}>
                        <td className="max-w-0 py-2 pl-4">
                          <div className="flex items-center gap-2.5">
                            <span className={`size-2 shrink-0 rounded-full ${dot}`} />
                            <div className="min-w-0">
                              <div className="truncate font-medium">
                                {g.name}
                                {g.mode === 'cluster' && <span className="ml-1.5 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">×{g.instances.length}</span>}
                                {g.port && <span className="ml-1.5 font-mono text-xs text-muted">:{g.port}</span>}
                              </div>
                              <div className="truncate font-mono text-xs text-muted">{g.cwd}</div>
                            </div>
                          </div>
                        </td>
                        <td className={`py-2 text-xs font-medium ${text}`}>{label}</td>
                        <td className="py-2 text-right tabular-nums">{g.cpu.toFixed(0)}%</td>
                        <td className="py-2 text-right tabular-nums">{bytes(g.memory)}</td>
                        <td className="py-2 pl-4 text-muted tabular-nums">{g.uptime ? duration((Date.now() - g.uptime) / 1000) : '—'}</td>
                        <td className={`py-2 text-right tabular-nums ${g.restarts > 5 ? 'text-warn' : ''}`}>{g.restarts}</td>
                        <td className="py-2 pr-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">
                            {online ? (
                              <>
                                <Button size="sm" variant="ghost" icon={RotateCw} loading={b === 'restart'} onClick={() => act(g.name, 'restart')}>Restart</Button>
                                <Button size="sm" variant="ghost" icon={Square} loading={b === 'stop'} onClick={() => act(g.name, 'stop')}>Stop</Button>
                              </>
                            ) : (
                              <Button size="sm" variant="ghost" icon={Play} loading={b === 'start' || b === 'restart'} onClick={() => act(g.name, g.status === 'errored' ? 'restart' : 'start')}>Start</Button>
                            )}
                            <Button size="sm" variant="ghost" icon={Rocket} onClick={() => setSelected(g.name)} title="Deploy">Deploy</Button>
                            <Button size="icon" variant="ghost" icon={MoreHorizontal} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 210, y: r.bottom + 4, g }); }} />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {grouped.length === 0 && (
                <div className="flex flex-col items-center gap-3 py-16 text-center text-sm text-muted">
                  <p>No apps running in PM2 for <b className="text-fg">{info.user}</b> yet.</p>
                  <Button variant="primary" icon={Plus} onClick={() => setShowNew(true)}>Start your first app</Button>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {current && (
        <div className="w-[48%] max-w-[760px] min-w-[440px]">
          <AppDrawer server={server} app={current} onClose={() => setSelected(null)} onOpenFiles={onOpenFiles} onChanged={loadApps} />
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Logs, deploy & details', icon: ScrollText, onClick: () => setSelected(menu.g.name) },
            { label: 'Open folder in Files', icon: FolderOpen, onClick: () => onOpenFiles(menu.g.cwd) },
            { label: 'Edit .env', icon: FileCog, onClick: () => onOpenFiles(menu.g.cwd, `${menu.g.cwd}/.env`) },
            '-',
            { label: 'Restart', icon: RotateCw, onClick: () => act(menu.g.name, 'restart') },
            menu.g.mode === 'cluster' && { label: 'Reload (zero downtime)', icon: Zap, onClick: () => act(menu.g.name, 'reload') },
            { label: 'Stop', icon: Square, onClick: () => act(menu.g.name, 'stop') },
            { label: 'Reset restart counter', icon: RefreshCw, onClick: () => act(menu.g.name, 'reset') },
            '-',
            { label: 'Remove from PM2', icon: Trash2, danger: true, onClick: () => setConfirm({ kind: 'delete', name: menu.g.name }) },
          ]}
        />
      )}

      {confirm?.kind === 'delete' && (
        <ConfirmModal title={`Remove ${confirm.name} from PM2?`} danger confirmText="Remove" onConfirm={async () => { await act(confirm.name, 'delete'); }} onClose={() => setConfirm(null)}>
          <p>The app stops and PM2 forgets it. Your code and files stay on the server — you can start it again with <b className="text-fg">New app</b>.</p>
        </ConfirmModal>
      )}
      {confirm?.kind === 'restart-all' && (
        <ConfirmModal title="Restart all apps?" confirmText="Restart all" onConfirm={async () => { await pm2Action('restart-all', 'All apps restarted'); loadApps(); }} onClose={() => setConfirm(null)}>
          <p>Every app in PM2 restarts. Each one will be briefly unavailable.</p>
        </ConfirmModal>
      )}

      {showNew && (
        <NewAppModal
          server={server}
          home={info.home}
          initialDir={newDir}
          onClose={() => { setShowNew(false); setNewDir(null); }}
          onCreated={(name) => {
            setShowNew(false);
            toast.success(`${name} is running`);
            loadApps();
            setSelected(name);
          }}
        />
      )}
    </div>
  );
}
