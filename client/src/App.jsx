import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, lockEvents } from './lib/api.js';
import { closeSocket, getSocket } from './lib/socket.js';
import LockScreen from './pages/LockScreen.jsx';
import Sidebar from './components/Sidebar.jsx';
import ServerForm from './components/ServerForm.jsx';
import ServerView from './components/ServerView.jsx';
import ServersHome from './components/shell/ServersHome.jsx';
import CommandPalette from './components/shell/CommandPalette.jsx';
import { bus, emit } from './lib/nav.js';
import { Button, Modal } from './components/ui.jsx';
import { Toaster } from './components/dialogs.jsx';

function Workspace({ onLock }) {
  const [servers, setServers] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [activeId, setActiveId] = useState(() => localStorage.getItem('activeServer'));
  const [sections, setSections] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sections') || '{}'); } catch { return {}; }
  });
  const [opened, setOpened] = useState(() => new Set()); // servers whose views stay mounted
  const [form, setForm] = useState(null); // null | { server?: obj }
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [palette, setPalette] = useState(false);
  const [theme, setTheme] = useState(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));

  const refresh = useCallback(async () => {
    const list = await api.get('/api/servers');
    setServers(list);
    setLoaded(true);
    return list;
  }, []);

  useEffect(() => {
    refresh().then((list) => {
      if (activeId && !list.some((s) => s.id === activeId)) setActiveId(null);
    });
    const socket = getSocket();
    const onStatus = ({ id, ...status }) => setServers((list) => list.map((s) => (s.id === id ? { ...s, ...status } : s)));
    socket.on('server:status', onStatus);
    socket.on('connect', refresh); // resync after reconnects
    return () => {
      socket.off('server:status', onStatus);
      socket.off('connect', refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  useEffect(() => {
    if (activeId) {
      localStorage.setItem('activeServer', activeId);
      setOpened((o) => (o.has(activeId) ? o : new Set(o).add(activeId)));
    } else localStorage.removeItem('activeServer');
  }, [activeId]);

  useEffect(() => localStorage.setItem('sections', JSON.stringify(sections)), [sections]);

  // Global shortcuts: Ctrl/⌘+K palette, Ctrl+` terminal.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        if (activeId) emit('terminal', { id: activeId });
      }
    };
    const onPalette = () => setPalette(true);
    window.addEventListener('keydown', onKey, true);
    bus.addEventListener('palette', onPalette);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      bus.removeEventListener('palette', onPalette);
    };
  }, [activeId]);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    localStorage.setItem('theme', next);
    setTheme(next);
  }

  async function onSaved(saved) {
    setForm(null);
    await refresh();
    setActiveId(saved.id);
  }

  async function doDelete() {
    const id = confirmDelete.id;
    await api.del(`/api/servers/${id}`);
    setConfirmDelete(null);
    setOpened((o) => {
      const n = new Set(o);
      n.delete(id);
      return n;
    });
    if (activeId === id) setActiveId(null);
    refresh();
  }

  const active = servers.find((s) => s.id === activeId);
  const sectionOf = (id) => sections[id] || 'overview';
  const setSection = (id, sec) => setSections((m) => ({ ...m, [id]: sec }));

  const paletteActions = {
    section: (sec) => active && setSection(active.id, sec),
    server: (id) => setActiveId(id),
    home: () => setActiveId(null),
    add: () => setForm({}),
    terminal: () => active && emit('terminal', { id: active.id, open: true }),
    connect: () => active && emit('connection', { id: active.id, connect: true }),
    disconnect: () => active && emit('connection', { id: active.id, connect: false }),
    theme: toggleTheme,
    lock: onLock,
  };

  return (
    <div className="flex h-full">
      <Sidebar
        servers={servers}
        active={active}
        section={active ? sectionOf(active.id) : null}
        onSelect={setActiveId}
        onSection={(sec) => active && setSection(active.id, sec)}
        onHome={() => setActiveId(null)}
        onAdd={() => setForm({})}
        onLock={onLock}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
      <main className="min-w-0 flex-1">
        {!loaded ? (
          <div className="flex h-full items-center justify-center text-muted"><Loader2 className="size-5 animate-spin" /></div>
        ) : (
          <>
            {servers.filter((s) => opened.has(s.id)).map((s) => (
              <ServerView
                key={s.id}
                server={s}
                active={s.id === activeId}
                section={sectionOf(s.id)}
                onSection={(sec) => setSection(s.id, sec)}
                onEdit={() => setForm({ server: s })}
                onDelete={() => setConfirmDelete(s)}
              />
            ))}
            {!active && <ServersHome servers={servers} onOpen={setActiveId} onAdd={() => setForm({})} />}
          </>
        )}
      </main>

      {palette && <CommandPalette servers={servers} active={active} onClose={() => setPalette(false)} actions={paletteActions} />}
      {form && <ServerForm server={form.server} onClose={() => setForm(null)} onSaved={onSaved} />}
      {confirmDelete && (
        <Modal
          title={`Remove ${confirmDelete.name}?`}
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <Button variant="danger" onClick={doDelete}>Remove server</Button>
            </>
          }
        >
          <p className="text-[13px] text-muted">
            <b className="text-fg">{confirmDelete.name}</b> ({confirmDelete.host}) and its saved login are removed from Serverly. Nothing on the server itself changes.
          </p>
        </Modal>
      )}
    </div>
  );
}

export default function App() {
  const [auth, setAuth] = useState(null); // { setup, unlocked }

  const check = useCallback(() => api.get('/api/auth/status').then(setAuth).catch(() => setAuth({ setup: true, unlocked: false })), []);

  useEffect(() => {
    check();
    const onLocked = () => {
      closeSocket();
      setAuth((a) => ({ ...(a || {}), setup: true, unlocked: false }));
    };
    lockEvents.addEventListener('locked', onLocked);
    return () => lockEvents.removeEventListener('locked', onLocked);
  }, [check]);

  async function lock() {
    await api.post('/api/auth/lock').catch(() => {});
    closeSocket();
    setAuth({ setup: true, unlocked: false });
  }

  if (!auth) {
    return <div className="flex h-full items-center justify-center text-muted"><Loader2 className="size-5 animate-spin" /></div>;
  }
  if (!auth.unlocked) return <LockScreen isSetup={auth.setup} onUnlocked={check} />;
  return (
    <>
      <Workspace onLock={lock} />
      <Toaster />
    </>
  );
}
