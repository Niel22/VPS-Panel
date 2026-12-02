import { useCallback, useEffect, useState } from 'react';
import { FolderSearch, Loader2, Plus, ScanSearch } from 'lucide-react';
import { api } from '../../lib/api.js';
import { bus } from '../../lib/nav.js';
import { Button } from '../ui.jsx';
import { PromptModal, toast } from '../dialogs.jsx';
import ProjectView from './ProjectView.jsx';

export default function LaravelPanel({ server, active, onOpenFiles }) {
  const base = `/api/servers/${server.id}/laravel`;
  const [projects, setProjects] = useState(null);
  const [selected, setSelected] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState(false);
  const connected = server.status === 'connected';

  const scan = useCallback(async (quiet = false) => {
    setScanning(true);
    try {
      const r = await api.post(`${base}/scan`);
      setProjects(r.projects);
      if (!quiet) toast.info(r.added ? `Found ${r.added} new project${r.added > 1 ? 's' : ''}` : 'No new Laravel projects found');
      return r.projects;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setScanning(false);
    }
  }, [base]);

  useEffect(() => {
    if (!active || !connected || projects) return;
    api.get(`${base}/projects`).then(async (r) => {
      // First visit: look for projects automatically.
      const list = r.projects.length ? r.projects : (await scan(true)) || [];
      setProjects(list);
      setSelected((s) => s || list[0]?.path || null);
    }).catch((e) => toast.error(e.message));
  }, [active, connected, projects, base, scan]);

  // The repo wizard added a project: reload and select it.
  useEffect(() => {
    const on = (e) => {
      if (e.detail?.id !== server.id) return;
      api.get(`${base}/projects`).then((r) => {
        setProjects(r.projects);
        setSelected(e.detail.path);
      }).catch(() => {});
    };
    bus.addEventListener('laravel:refresh', on);
    return () => bus.removeEventListener('laravel:refresh', on);
  }, [server.id, base]);

  async function remove(path) {
    const r = await api.del(`${base}/projects?path=${encodeURIComponent(path)}`);
    setProjects(r.projects);
    setSelected(r.projects[0]?.path || null);
  }

  if (!projects) return <div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted" /></div>;
  const current = projects.find((p) => p.path === selected);

  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex items-center justify-between px-3 pt-3 pb-2">
          <span className="text-xs font-semibold tracking-wide text-muted uppercase">Laravel projects</span>
          <div className="flex">
            <Button size="icon" variant="ghost" icon={ScanSearch} loading={scanning} onClick={() => scan()} title="Scan the server for projects" />
            <Button size="icon" variant="ghost" icon={Plus} onClick={() => setAdding(true)} title="Add by folder" />
          </div>
        </div>
        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {projects.map((p) => (
            <button key={p.path} onClick={() => setSelected(p.path)} className={`w-full rounded-lg px-2.5 py-2 text-left transition ${selected === p.path ? 'bg-accent/10' : 'hover:bg-panel-2'}`}>
              <div className="truncate text-sm font-medium">{p.name}</div>
              <div className="truncate font-mono text-[11px] text-muted">{p.path}</div>
            </button>
          ))}
          {projects.length === 0 && (
            <div className="space-y-3 px-2.5 py-4 text-sm text-muted">
              <p>No Laravel projects found in /var/www, /home, /srv or /opt.</p>
              <Button size="sm" icon={FolderSearch} onClick={() => setAdding(true)}>Add by folder</Button>
            </div>
          )}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        {current ? (
          <ProjectView key={current.path} server={server} project={current} onOpenFiles={onOpenFiles} onRemove={remove} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted">Pick or add a Laravel project.</div>
        )}
      </div>
      {adding && (
        <PromptModal
          title="Add a Laravel project"
          label="Project folder (the one with the artisan file)"
          initial="/var/www/"
          placeholder="/var/www/my-shop"
          confirmText="Add"
          onClose={() => setAdding(false)}
          onSubmit={async (path) => {
            const r = await api.post(`${base}/projects`, { path: path.replace(/\/+$/, '') });
            setProjects(r.projects);
            setSelected(path.replace(/\/+$/, ''));
          }}
        />
      )}
    </div>
  );
}
