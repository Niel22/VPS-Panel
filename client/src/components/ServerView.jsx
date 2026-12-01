import { useEffect, useRef, useState } from 'react';
import { Cog, FolderOpen, Hexagon, LayoutDashboard, Pencil, ScrollText, Plug, PlugZap, Plus, ShieldAlert, SquareTerminal, Trash2, Unplug, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { Button, ErrorNote, Modal, StatusDot } from './ui.jsx';
import Dashboard from './Dashboard.jsx';
import Terminal from './Terminal.jsx';
import FileManager from './files/FileManager.jsx';
import ServicesPanel from './system/ServicesPanel.jsx';
import LogsPanel from './system/LogsPanel.jsx';
import NodePanel from './node/NodePanel.jsx';

let termCounter = 0;
const newTerm = (n) => ({ id: `t${++termCounter}`, title: `Shell ${n}` });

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
    <Modal
      title="Server identity changed"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={busy} onClick={trust}>I trust it — connect</Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div className="flex gap-3 rounded-lg border border-warn/30 bg-warn/10 p-3 text-warn">
          <ShieldAlert className="size-5 shrink-0" />
          <p>
            <b>{server.host}</b> is presenting a different host key than last time. That's normal if you reinstalled or rebuilt the
            server. If you didn't, someone may be intercepting the connection — don't continue.
          </p>
        </div>
        <div>
          <div className="label">Previously trusted</div>
          <code className="block rounded-md bg-panel-2 px-2 py-1.5 text-xs break-all">SHA256:{server.hostKey}</code>
        </div>
        <div>
          <div className="label">Now presenting</div>
          <code className="block rounded-md bg-panel-2 px-2 py-1.5 text-xs break-all">SHA256:{server.fingerprint}</code>
        </div>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

export default function ServerView({ server, active, onEdit, onDelete }) {
  const [tab, setTab] = useState('overview');
  const [terms, setTerms] = useState(() => [newTerm(1)]);
  const [activeTerm, setActiveTerm] = useState(() => null);
  const [busy, setBusy] = useState(false);
  const [showHostKey, setShowHostKey] = useState(false);
  const [filesNav, setFilesNav] = useState(null); // jump the Files tab to a folder (and open a file)
  const openInFiles = (path, file) => {
    setFilesNav({ path, file, n: Date.now() });
    setTab('files');
  };
  const autoTried = useRef(false);
  const connected = server.status === 'connected';
  const connecting = server.status === 'connecting' || busy;

  const currentTerm = activeTerm && terms.some((t) => t.id === activeTerm) ? activeTerm : terms[0]?.id;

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

  function addTerm() {
    const t = newTerm(terms.length + 1);
    setTerms((ts) => [...ts, t]);
    setActiveTerm(t.id);
    setTab('terminal');
  }

  function closeTerm(id) {
    setTerms((ts) => {
      const next = ts.filter((t) => t.id !== id);
      return next.length ? next : [newTerm(1)];
    });
  }

  const tabs = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'files', label: 'Files', icon: FolderOpen },
    { id: 'node', label: 'Node.js', icon: Hexagon },
    { id: 'services', label: 'Services', icon: Cog },
    { id: 'logs', label: 'Logs', icon: ScrollText },
    { id: 'terminal', label: 'Terminal', icon: SquareTerminal },
  ];

  return (
    <div className="flex h-full flex-col" style={{ display: active ? 'flex' : 'none' }}>
      {/* Header */}
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <div className="size-9 shrink-0 rounded-lg" style={{ background: `${server.color || '#4f8cff'}22`, border: `1px solid ${server.color || '#4f8cff'}55` }}>
          <div className="flex size-full items-center justify-center text-sm font-bold" style={{ color: server.color || '#4f8cff' }}>
            {server.name.slice(0, 2).toUpperCase()}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-base font-semibold">{server.name}</h1>
            <StatusDot status={connecting ? 'connecting' : server.status} />
            <span className="text-xs text-muted capitalize">{connecting ? 'connecting…' : server.status}</span>
          </div>
          <div className="truncate font-mono text-xs text-muted">
            {server.username}@{server.host}{server.port !== 22 ? `:${server.port}` : ''}
            {server.info?.os ? <span className="font-sans"> · {server.info.os}</span> : null}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {connected ? (
            <Button size="sm" icon={Unplug} onClick={disconnect}>Disconnect</Button>
          ) : (
            <Button size="sm" variant="primary" icon={Plug} loading={connecting} onClick={connect}>Connect</Button>
          )}
          <Button size="icon" variant="ghost" icon={Pencil} onClick={onEdit} title="Edit server" />
          <Button size="icon" variant="ghost" icon={Trash2} onClick={onDelete} title="Remove server" />
        </div>
      </header>

      {/* Tabs */}
      <nav className="flex items-center gap-1 border-b border-line bg-panel px-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium transition ${tab === t.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}
          >
            <t.icon className="size-4" /> {t.label}
          </button>
        ))}
        <span className="ml-auto pr-2 text-xs text-muted">Laravel, domains & more arrive in the next phases</span>
      </nav>

      {/* Body */}
      <div className="relative min-h-0 flex-1">
        {!connected && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-bg/80 p-6 backdrop-blur-[2px]">
            <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 text-center shadow-xl">
              <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-accent/15 text-accent">
                <PlugZap className="size-5" />
              </div>
              <h2 className="font-semibold">{connecting ? `Connecting to ${server.host}…` : 'Not connected'}</h2>
              <p className="mt-1 text-sm text-muted">
                {connecting ? 'Logging in over SSH.' : 'Connect to see live stats and open a terminal.'}
              </p>
              {server.status === 'error' && server.error && (
                <div className="mt-4 text-left">
                  <ErrorNote>{server.error}</ErrorNote>
                </div>
              )}
              <div className="mt-5 flex justify-center gap-2">
                {server.errorCode === 'HOSTKEY_MISMATCH' ? (
                  <Button variant="danger" icon={ShieldAlert} onClick={() => setShowHostKey(true)}>Review host key</Button>
                ) : (
                  <Button variant="primary" icon={Plug} loading={connecting} onClick={connect}>{server.status === 'error' ? 'Try again' : 'Connect'}</Button>
                )}
                {server.status === 'error' && <Button icon={Pencil} onClick={onEdit}>Edit details</Button>}
              </div>
            </div>
          </div>
        )}

        <div className="h-full overflow-y-auto" style={{ display: tab === 'overview' ? 'block' : 'none' }}>
          <Dashboard server={server} active={active && tab === 'overview'} />
        </div>

        <div className="h-full" style={{ display: tab === 'files' ? 'block' : 'none' }}>
          <FileManager server={server} active={active && tab === 'files'} navigate={filesNav} />
        </div>
        <div className="h-full" style={{ display: tab === 'node' ? 'block' : 'none' }}>
          <NodePanel server={server} active={active && tab === 'node'} onOpenFiles={openInFiles} />
        </div>
        <div className="h-full" style={{ display: tab === 'services' ? 'block' : 'none' }}>
          <ServicesPanel server={server} active={active && tab === 'services'} />
        </div>
        <div className="h-full" style={{ display: tab === 'logs' ? 'block' : 'none' }}>
          <LogsPanel server={server} active={active && tab === 'logs'} />
        </div>

        {connected && (
          <div className="flex h-full flex-col" style={{ display: tab === 'terminal' ? 'flex' : 'none' }}>
            <div className="flex items-center gap-1 border-b border-[#1b2130] bg-[#0f131b] px-2 py-1.5">
              {terms.map((t) => (
                <div
                  key={t.id}
                  onClick={() => setActiveTerm(t.id)}
                  className={`group flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-xs font-medium ${currentTerm === t.id ? 'bg-[#1d2433] text-white' : 'text-[#8a93a6] hover:text-white'}`}
                >
                  <SquareTerminal className="size-3.5" />
                  {t.title}
                  <button onClick={(e) => { e.stopPropagation(); closeTerm(t.id); }} className="opacity-50 hover:opacity-100" title="Close shell">
                    <X className="size-3" />
                  </button>
                </div>
              ))}
              <button onClick={addTerm} className="rounded-md p-1 text-[#8a93a6] hover:bg-[#1d2433] hover:text-white" title="New shell">
                <Plus className="size-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              {terms.map((t) => (
                <Terminal key={t.id} serverId={server.id} termId={t.id} connected={connected} visible={active && tab === 'terminal' && currentTerm === t.id} />
              ))}
            </div>
          </div>
        )}
      </div>

      {showHostKey && <HostKeyDialog server={server} onClose={() => setShowHostKey(false)} onTrusted={connect} />}
    </div>
  );
}
