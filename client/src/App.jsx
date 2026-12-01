import { useCallback, useEffect, useState } from 'react';
import { Loader2, Plus, ServerCog } from 'lucide-react';
import { api, lockEvents } from './lib/api.js';
import { closeSocket, getSocket } from './lib/socket.js';
import LockScreen from './pages/LockScreen.jsx';
import Sidebar from './components/Sidebar.jsx';
import ServerForm from './components/ServerForm.jsx';
import ServerView from './components/ServerView.jsx';
import { Button, Modal } from './components/ui.jsx';
import { Toaster } from './components/dialogs.jsx';

function Workspace({ onLock }) {
  const [servers, setServers] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [activeId, setActiveId] = useState(() => localStorage.getItem('activeServer'));
  const [opened, setOpened] = useState(() => new Set()); // servers whose views stay mounted
  const [form, setForm] = useState(null); // null | { server?: obj }
  const [confirmDelete, setConfirmDelete] = useState(null);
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

  return (
    <div className="flex h-full">
      <Sidebar
        servers={servers}
        activeId={activeId}
        onSelect={setActiveId}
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
                onEdit={() => setForm({ server: s })}
                onDelete={() => setConfirmDelete(s)}
              />
            ))}
            {!active && (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-accent/15 text-accent">
                  <ServerCog className="size-7" />
                </div>
                <h1 className="text-xl font-semibold">{servers.length ? 'Pick a server' : 'Add your first server'}</h1>
                <p className="mt-1.5 max-w-sm text-sm text-muted">
                  {servers.length
                    ? 'Choose a server on the left to connect, see its live stats and open a terminal.'
                    : 'Enter its IP address, username and password (or SSH key). Logins are encrypted and stay on this computer.'}
                </p>
                {!servers.length && <Button variant="primary" icon={Plus} className="mt-5" onClick={() => setForm({})}>Add server</Button>}
              </div>
            )}
          </>
        )}
      </main>

      {form && <ServerForm server={form.server} onClose={() => setForm(null)} onSaved={onSaved} />}
      {confirmDelete && (
        <Modal
          title="Remove server?"
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmDelete(null)}>Cancel</Button>
              <Button variant="danger" onClick={doDelete}>Remove</Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            <b className="text-fg">{confirmDelete.name}</b> ({confirmDelete.host}) and its saved login will be removed from this app. Nothing on the server itself is changed.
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
