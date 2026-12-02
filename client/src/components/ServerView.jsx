import { useEffect, useRef, useState } from 'react';
import { ChevronRight, MoreHorizontal, Pencil, Plug, ShieldAlert, SquareTerminal, Trash2, Unplug } from 'lucide-react';
import { api } from '../lib/api.js';
import { bus, emit, sectionById } from '../lib/nav.js';
import { resetStats } from '../lib/stats.js';
import { Button, ErrorNote, Modal, StatusDot } from './ui.jsx';
import { ContextMenu } from './dialogs.jsx';
import { ServerAvatar } from './Sidebar.jsx';
import TerminalDock from './shell/TerminalDock.jsx';
import StatusBar from './shell/StatusBar.jsx';
import Dashboard from './Dashboard.jsx';
import FileManager from './files/FileManager.jsx';
import ServicesPanel from './system/ServicesPanel.jsx';
import LogsPanel from './system/LogsPanel.jsx';
import NodePanel from './node/NodePanel.jsx';
import LaravelPanel from './laravel/LaravelPanel.jsx';
import DomainsPanel from './domains/DomainsPanel.jsx';
import DatabasesPanel from './db/DatabasesPanel.jsx';
import MaintenancePanel from './maint/MaintenancePanel.jsx';
import DeploymentsPanel from './deploy/DeploymentsPanel.jsx';

function HostKeyDialog({ server, onClose, onTrusted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function trust() {
    setBusy(true);
    setError('');
    try {
      await api.post(`/api/servers/${server.id}/forget-hostkey`);
      await onTrusted();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Server identity changed" onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} onClick={trust}>I trust it — connect</Button></>}>
      <div className="space-y-3 text-[13px]">
        <div className="flex gap-3 rounded-md border border-warn/30 bg-warn/10 p-3 text-warn">
          <ShieldAlert className="size-5 shrink-0" />
          <p><b>{server.host}</b> is presenting a different host key than last time. That's normal if you reinstalled or rebuilt the server. If you didn't, someone may be intercepting the connection — don't continue.</p>
        </div>
        <div><div className="label">Previously trusted</div><code className="block px-2 py-1.5 text-xs break-all">SHA256:{server.hostKey}</code></div>
        <div><div className="label">Now presenting</div><code className="block px-2 py-1.5 text-xs break-all">SHA256:{server.fingerprint}</code></div>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

function ConnectScreen({ server, connecting, onConnect, onEdit, onHostKey }) {
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-bg p-6">
      <div className="w-full max-w-sm text-center">
        <ServerAvatar server={server} size={52} className="mx-auto" />
        <h2 className="mt-4 text-lg font-semibold tracking-tight">{server.name}</h2>
        <p className="font-mono text-[12px] text-muted">{server.username}@{server.host}{server.port !== 22 ? `:${server.port}` : ''}</p>
        <p className="mt-4 text-[13px] text-muted">
          {connecting ? 'Logging in over SSH…' : server.status === 'error' ? 'Couldn’t connect to this server.' : 'Not connected.'}
        </p>
        {server.status === 'error' && server.error && <div className="mt-3 text-left"><ErrorNote>{server.error}</ErrorNote></div>}
        <div className="mt-5 flex justify-center gap-2">
          {server.errorCode === 'HOSTKEY_MISMATCH' ? (
            <Button variant="danger" icon={ShieldAlert} onClick={onHostKey}>Review host key</Button>
          ) : (
            <Button variant="primary" icon={Plug} loading={connecting} onClick={onConnect}>{server.status === 'error' ? 'Try again' : 'Connect'}</Button>
          )}
          {server.status === 'error' && <Button icon={Pencil} onClick={onEdit}>Edit details</Button>}
        </div>
      </div>
    </div>
  );
}

export default function ServerView({ server, active, section, onSection, onEdit, onDelete }) {
  const [busy, setBusy] = useState(false);
  const [showHostKey, setShowHostKey] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const [menu, setMenu] = useState(null);
  const [filesNav, setFilesNav] = useState(null); // jump Files to a folder (and open a file)
  const autoTried = useRef(false);
  const connected = server.status === 'connected';
  const connecting = server.status === 'connecting' || busy;
  const meta = sectionById(section);

  const openInFiles = (path, file, opts = {}) => {
    setFilesNav({ path, file, admin: !!opts.admin, n: Date.now() });
    onSection('files');
  };

  // After cloning a repo: hand off to the right place to finish setting it up.
  async function onRepoConnected({ type, dir }) {
    if (type === 'laravel') {
      await api.post(`/api/servers/${server.id}/laravel/projects`, { path: dir }).catch(() => {});
      onSection('laravel');
      setTimeout(() => emit('laravel:refresh', { id: server.id, path: dir }));
    } else if (type === 'node') {
      onSection('node');
      setTimeout(() => emit('node:new-app', { id: server.id, dir }));
    } else openInFiles(dir);
  }

  async function connect() {
    setBusy(true);
    try {
      await api.post(`/api/servers/${server.id}/connect`);
    } catch (err) {
      if (err.code === 'HOSTKEY_MISMATCH') setShowHostKey(true);
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    setDockOpen(false);
    resetStats(server.id);
    await api.post(`/api/servers/${server.id}/disconnect`).catch(() => {});
  }

  // Opening a server connects to it automatically (once per visit).
  useEffect(() => {
    if (active && !autoTried.current && server.status === 'disconnected') {
      autoTried.current = true;
      connect();
    }
    if (!active) autoTried.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Terminal toggle from the sidebar, palette or Ctrl+`.
  useEffect(() => {
    const on = (e) => {
      if (e.detail?.id !== server.id || !connected) return;
      setDockOpen((o) => (e.detail.open ? true : !o));
    };
    const onConn = (e) => e.detail?.id === server.id && (e.detail.connect ? connect() : disconnect());
    bus.addEventListener('terminal', on);
    bus.addEventListener('connection', onConn);
    return () => {
      bus.removeEventListener('terminal', on);
      bus.removeEventListener('connection', onConn);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, connected]);

  const panel = (id, node, cls = 'h-full') => (
    <div className={cls} style={{ display: section === id ? 'block' : 'none' }}>{node}</div>
  );
  const on = (id) => active && section === id;

  return (
    <div className="flex h-full flex-col" style={{ display: active ? 'flex' : 'none' }}>
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-panel px-5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]">
          <span className="truncate text-muted">{server.name}</span>
          <ChevronRight className="size-3.5 shrink-0 text-faint" />
          <meta.icon className="size-4 shrink-0 text-muted" />
          <span className="truncate font-semibold">{meta.label}</span>
          <span className="ml-2 hidden truncate text-muted xl:inline">{meta.desc}</span>
        </div>
        <span className="flex items-center gap-1.5 rounded-full border border-line px-2.5 py-0.5 text-[11.5px] text-muted">
          <StatusDot status={connecting ? 'connecting' : server.status} className="!size-1.5" />
          {connecting ? 'Connecting' : connected ? 'Connected' : server.status === 'error' ? 'Error' : 'Offline'}
        </span>
        {connected && (
          <Button size="sm" variant={dockOpen ? 'secondary' : 'ghost'} icon={SquareTerminal} onClick={() => setDockOpen((o) => !o)} title="Terminal (Ctrl+`)">
            Terminal
          </Button>
        )}
        <Button size="icon" variant="ghost" icon={MoreHorizontal} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 210, y: r.bottom + 4 }); }} />
      </header>

      {/* Content */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!connected && <ConnectScreen server={server} connecting={connecting} onConnect={connect} onEdit={onEdit} onHostKey={() => setShowHostKey(true)} />}
        {panel('overview', <Dashboard server={server} active={on('overview')} />, 'h-full overflow-y-auto')}
        {panel('files', <FileManager server={server} active={on('files')} navigate={filesNav} />)}
        {panel('deployments', <DeploymentsPanel server={server} active={on('deployments')} onSection={onSection} onConnected={onRepoConnected} />)}
        {panel('node', <NodePanel server={server} active={on('node')} onOpenFiles={openInFiles} />)}
        {panel('laravel', <LaravelPanel server={server} active={on('laravel')} onOpenFiles={openInFiles} />)}
        {panel('domains', <DomainsPanel server={server} active={on('domains')} onOpenFiles={openInFiles} />)}
        {panel('databases', <DatabasesPanel server={server} active={on('databases')} />)}
        {panel('maintenance', <MaintenancePanel server={server} active={on('maintenance')} />)}
        {panel('services', <ServicesPanel server={server} active={on('services')} />)}
        {panel('logs', <LogsPanel server={server} active={on('logs')} />)}
      </div>

      <TerminalDock server={server} open={dockOpen && connected} active={active} onClose={() => setDockOpen(false)} />
      <StatusBar server={server} active={active} dockOpen={dockOpen} onToggleDock={() => setDockOpen((o) => !o)} />

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          connected ? { label: 'Disconnect', icon: Unplug, onClick: disconnect } : { label: 'Connect', icon: Plug, onClick: connect },
          { label: 'Edit server', icon: Pencil, onClick: onEdit },
          '-',
          { label: 'Remove server', icon: Trash2, danger: true, onClick: onDelete },
        ]} />
      )}
      {showHostKey && <HostKeyDialog server={server} onClose={() => setShowHostKey(false)} onTrusted={connect} />}
    </div>
  );
}
