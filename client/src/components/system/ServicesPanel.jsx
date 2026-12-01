import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Loader2, MoreHorizontal, Play, Power, PowerOff, RefreshCw, RotateCw, Search, ShieldAlert, Square, X,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button } from '../ui.jsx';
import { ConfirmModal, ContextMenu, toast } from '../dialogs.jsx';
import LogViewer from './LogViewer.jsx';

const short = (name) => name.replace(/\.service$/, '');
const RISKY = /^(ssh|sshd|networking|systemd-networkd|NetworkManager|systemd-resolved|dbus)\.service$/;

function stateOf(s) {
  if (s.active === 'failed') return { label: 'Failed', dot: 'bg-bad', text: 'text-bad' };
  if (s.active === 'active') return { label: s.sub === 'running' ? 'Running' : s.sub === 'exited' ? 'Done (oneshot)' : s.sub, dot: 'bg-ok', text: 'text-ok' };
  if (s.active === 'activating' || s.active === 'reloading') return { label: 'Starting…', dot: 'bg-warn animate-pulse', text: 'text-warn' };
  if (s.active === 'deactivating') return { label: 'Stopping…', dot: 'bg-warn animate-pulse', text: 'text-warn' };
  return { label: 'Stopped', dot: 'bg-muted/40', text: 'text-muted' };
}

function fmtTime(ts) {
  if (!ts || ts === 'n/a') return '—';
  const d = new Date(ts.replace(/ [A-Z]{2,5}$/, ''));
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString();
}

function ServiceDetail({ server, name, onClose, onAction, busy }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api.get(`/api/servers/${server.id}/services/${encodeURIComponent(name)}`).then(setDetail).catch((e) => setError(e.message));
  }, [server.id, name]);
  useEffect(() => {
    setDetail(null);
    load();
  }, [load, busy]);

  const p = detail?.props || {};
  const active = p.ActiveState === 'active';
  const mem = Number(p.MemoryCurrent);
  const cpu = Number(p.CPUUsageNSec);
  const rows = [
    ['State', `${p.ActiveState || '—'} (${p.SubState || '—'})`],
    ['Start on boot', p.UnitFileState || '—'],
    [active ? 'Running since' : 'Stopped since', fmtTime(active ? p.ActiveEnterTimestamp : p.InactiveEnterTimestamp)],
    ['Main PID', p.MainPID && p.MainPID !== '0' ? p.MainPID : '—'],
    ['Memory', mem && mem < 2 ** 60 ? bytes(mem) : '—'],
    ['CPU time', cpu && cpu < 2 ** 60 ? `${(cpu / 1e9).toFixed(1)} s` : '—'],
    ['Restarts', p.NRestarts || '0'],
    ['Last result', p.Result || '—'],
    ['Unit file', p.FragmentPath || '—'],
  ];

  return (
    <div className="flex h-full flex-col border-l border-line bg-panel">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{short(name)}</div>
          <div className="truncate text-xs text-muted">{p.Description || ' '}</div>
        </div>
        {active ? (
          <>
            <Button size="sm" icon={RotateCw} loading={busy === 'restart'} onClick={() => onAction(name, 'restart')}>Restart</Button>
            <Button size="sm" icon={Square} loading={busy === 'stop'} onClick={() => onAction(name, 'stop')}>Stop</Button>
          </>
        ) : (
          <Button size="sm" variant="primary" icon={Play} loading={busy === 'start'} onClick={() => onAction(name, 'start')}>Start</Button>
        )}
        <Button size="icon" variant="ghost" icon={X} onClick={onClose} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {error && <div className="text-sm text-bad">{error}</div>}
        {!detail && !error && <Loader2 className="size-4 animate-spin text-muted" />}
        {detail && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {rows.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="truncate font-mono text-xs leading-5" title={String(v)}>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="text-xs font-semibold tracking-wide text-muted uppercase">Logs</div>
        <div className="min-h-[320px] flex-1">
          <LogViewer serverId={server.id} source={{ type: 'journal', unit: name }} title={`journalctl -u ${short(name)}`} compact />
        </div>
      </div>
    </div>
  );
}

export default function ServicesPanel({ server, active }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState('important');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState({}); // name -> action
  const [selected, setSelected] = useState(null);
  const [menu, setMenu] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const connected = server.status === 'connected';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.get(`/api/servers/${server.id}/services`));
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [server.id]);

  useEffect(() => {
    if (!active || !connected) return;
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [active, connected, load]);

  async function doAction(name, action) {
    setBusy((b) => ({ ...b, [name]: action }));
    try {
      await api.post(`/api/servers/${server.id}/services/${encodeURIComponent(name)}/${action}`);
      const done = { start: 'started', stop: 'stopped', restart: 'restarted', reload: 'reloaded', enable: 'will start on boot', disable: "won't start on boot" }[action];
      toast.success(`${short(name)} ${done}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy((b) => {
        const n = { ...b };
        delete n[name];
        return n;
      });
      load();
    }
  }

  function action(name, act) {
    if (RISKY.test(name) && ['stop', 'restart', 'disable'].includes(act)) {
      setConfirm({ name, act });
    } else doAction(name, act);
  }

  const services = data?.services || [];
  const counts = useMemo(() => ({
    important: services.filter((s) => s.important).length,
    running: services.filter((s) => s.active === 'active' && s.sub === 'running').length,
    failed: services.filter((s) => s.active === 'failed').length,
    all: services.length,
  }), [services]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return services.filter((s) => {
      if (q) return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
      if (view === 'important') return s.important || s.active === 'failed';
      if (view === 'running') return s.active === 'active' && s.sub === 'running';
      if (view === 'failed') return s.active === 'failed';
      return true;
    }).sort((a, b) => Number(b.active === 'failed') - Number(a.active === 'failed') || a.name.localeCompare(b.name));
  }, [services, view, query]);

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted">
        {error ? <div className="text-center"><p className="mb-3">{error}</p><Button icon={RefreshCw} onClick={load}>Try again</Button></div> : <Loader2 className="size-5 animate-spin" />}
      </div>
    );
  }
  if (!data.systemd) {
    return <div className="p-8 text-center text-sm text-muted">This server doesn't use systemd, so services can't be managed here yet. Use the Terminal tab.</div>;
  }

  const canManage = data.canManage;
  const chips = [['important', 'Important'], ['running', 'Running'], ['failed', 'Failed'], ['all', 'All']];

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
          <div className="flex gap-1 rounded-lg border border-line bg-panel-2 p-0.5">
            {chips.map(([id, label]) => (
              <button
                key={id}
                onClick={() => { setView(id); setQuery(''); }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${view === id && !query ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg'}`}
              >
                {label} <span className={id === 'failed' && counts.failed ? 'text-bad' : 'opacity-60'}>{counts[id]}</span>
              </button>
            ))}
          </div>
          <div className="relative w-56">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
            <input className="input !py-1.5 pl-8 text-xs" placeholder="Search all services" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <span className="flex-1" />
          <Button size="icon" variant="ghost" icon={RefreshCw} onClick={load} className={loading ? '[&>svg]:animate-spin' : ''} title="Refresh" />
        </div>

        {!canManage && (
          <div className="flex items-start gap-2.5 border-b border-warn/30 bg-warn/10 px-4 py-2.5 text-sm text-warn">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" />
            <span>You can see services, but starting or stopping them needs root. {server.info?.sudo === 'denied' ? 'Your user is not allowed to use sudo on this server.' : 'Add your sudo password in the server settings (pencil icon at the top).'}</span>
          </div>
        )}
        {counts.failed > 0 && view !== 'failed' && !query && (
          <button onClick={() => setView('failed')} className="flex items-center gap-2 border-b border-bad/30 bg-bad/10 px-4 py-2 text-left text-sm text-bad hover:bg-bad/15">
            <AlertTriangle className="size-4" /> {counts.failed} service{counts.failed > 1 ? 's have' : ' has'} failed — click to see {counts.failed > 1 ? 'them' : 'it'}
          </button>
        )}

        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-panel text-xs text-muted">
              <tr className="border-b border-line text-left">
                <th className="py-2 pl-4 font-medium">Service</th>
                <th className="w-36 py-2 font-medium">Status</th>
                <th className="w-32 py-2 font-medium">Start on boot</th>
                <th className="w-56 py-2 pr-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => {
                const st = stateOf(s);
                const b = busy[s.name];
                const isActive = s.active === 'active' || s.active === 'activating' || s.active === 'reloading';
                const toggleable = s.enabled === 'enabled' || s.enabled === 'disabled';
                return (
                  <tr
                    key={s.name}
                    onClick={() => setSelected(s.name)}
                    className={`cursor-pointer border-b border-line/50 ${selected === s.name ? 'bg-accent/10' : 'hover:bg-panel-2/60'}`}
                  >
                    <td className="max-w-0 py-2 pl-4">
                      <div className="flex items-center gap-2.5">
                        <span className={`size-2 shrink-0 rounded-full ${st.dot}`} />
                        <div className="min-w-0">
                          <div className="truncate font-medium">{short(s.name)}</div>
                          {s.description && <div className="truncate text-xs text-muted">{s.description}</div>}
                        </div>
                      </div>
                    </td>
                    <td className={`py-2 text-xs font-medium ${st.text}`}>{st.label}</td>
                    <td className="py-2" onClick={(e) => e.stopPropagation()}>
                      {toggleable ? (
                        <button
                          disabled={!canManage || !!b}
                          onClick={() => action(s.name, s.enabled === 'enabled' ? 'disable' : 'enable')}
                          className={`relative h-5 w-9 rounded-full transition disabled:opacity-50 ${s.enabled === 'enabled' ? 'bg-ok' : 'bg-line'}`}
                          title={s.enabled === 'enabled' ? 'Starts on boot — click to disable' : "Doesn't start on boot — click to enable"}
                        >
                          <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${s.enabled === 'enabled' ? 'left-[18px]' : 'left-0.5'}`} />
                        </button>
                      ) : (
                        <span className="text-xs text-muted">{s.enabled || '—'}</span>
                      )}
                    </td>
                    <td className="py-2 pr-3" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {isActive ? (
                          <>
                            <Button size="sm" variant="ghost" icon={RotateCw} disabled={!canManage} loading={b === 'restart'} onClick={() => action(s.name, 'restart')}>Restart</Button>
                            <Button size="sm" variant="ghost" icon={Square} disabled={!canManage} loading={b === 'stop'} onClick={() => action(s.name, 'stop')}>Stop</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="ghost" icon={Play} disabled={!canManage || s.load === 'masked'} loading={b === 'start'} onClick={() => action(s.name, 'start')}>Start</Button>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          icon={MoreHorizontal}
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setMenu({ x: r.right - 200, y: r.bottom + 4, s });
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {list.length === 0 && <div className="py-12 text-center text-sm text-muted">No services match.</div>}
        </div>
      </div>

      {selected && (
        <div className="w-[46%] max-w-[720px] min-w-[420px]">
          <ServiceDetail server={server} name={selected} busy={busy[selected]} onClose={() => setSelected(null)} onAction={action} />
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Details & logs', icon: Search, onClick: () => setSelected(menu.s.name) },
            '-',
            { label: 'Start', icon: Play, disabled: !canManage, onClick: () => action(menu.s.name, 'start') },
            { label: 'Restart', icon: RotateCw, disabled: !canManage, onClick: () => action(menu.s.name, 'restart') },
            { label: 'Reload config', icon: RefreshCw, hint: 'no downtime', disabled: !canManage, onClick: () => action(menu.s.name, 'reload') },
            { label: 'Stop', icon: Square, disabled: !canManage, onClick: () => action(menu.s.name, 'stop') },
            '-',
            { label: 'Start on boot', icon: Power, disabled: !canManage || menu.s.enabled === 'enabled', onClick: () => action(menu.s.name, 'enable') },
            { label: "Don't start on boot", icon: PowerOff, disabled: !canManage || menu.s.enabled !== 'enabled', onClick: () => action(menu.s.name, 'disable') },
          ]}
        />
      )}

      {confirm && (
        <ConfirmModal
          title={`${confirm.act[0].toUpperCase()}${confirm.act.slice(1)} ${short(confirm.name)}?`}
          danger
          confirmText={`Yes, ${confirm.act}`}
          onConfirm={async () => { doAction(confirm.name, confirm.act); }}
          onClose={() => setConfirm(null)}
        >
          <p>
            <b className="text-fg">{short(confirm.name)}</b> is how this app (and you) connect to the server.
            {confirm.act === 'restart' ? ' Restarting is usually safe, but if its config is broken it may not come back.' : ' If you stop or disable it, you can lose access and may need your hosting provider’s console to fix it.'}
          </p>
        </ConfirmModal>
      )}
    </div>
  );
}
