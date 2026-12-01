import { useState } from 'react';
import { Lock, Moon, Plus, Search, Server, Sun } from 'lucide-react';
import { Button, StatusDot } from './ui.jsx';

export default function Sidebar({ servers, activeId, onSelect, onAdd, onLock, theme, onToggleTheme }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const list = q ? servers.filter((s) => `${s.name} ${s.host} ${s.username}`.toLowerCase().includes(q)) : servers;

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-line bg-panel">
      <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
        <div className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
          <Server className="size-4" />
        </div>
        <div className="font-semibold">VPS Panel</div>
      </div>

      <div className="px-3 pb-2">
        <Button variant="primary" icon={Plus} className="w-full justify-center" onClick={onAdd}>Add server</Button>
      </div>

      {servers.length > 4 && (
        <div className="relative px-3 pb-2">
          <Search className="pointer-events-none absolute top-1/2 left-5.5 size-3.5 -translate-y-1/2 text-muted" />
          <input className="input !py-1.5 pl-8" placeholder="Search servers" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}

      <div className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted uppercase">Servers</div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {list.map((s) => (
          <button
            key={s.id}
            onClick={() => onSelect(s.id)}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${activeId === s.id ? 'bg-panel-2' : 'hover:bg-panel-2/60'}`}
          >
            <span className="h-7 w-1 shrink-0 rounded-full" style={{ background: s.color || 'var(--accent)' }} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{s.name}</span>
              <span className="block truncate font-mono text-[11px] text-muted">{s.host}</span>
            </span>
            <StatusDot status={s.status} />
          </button>
        ))}
        {servers.length === 0 && <p className="px-2.5 py-3 text-sm text-muted">No servers yet. Add your first one above.</p>}
        {servers.length > 0 && list.length === 0 && <p className="px-2.5 py-3 text-sm text-muted">No matches.</p>}
      </nav>

      <div className="flex items-center justify-between border-t border-line px-3 py-2.5">
        <Button variant="ghost" size="sm" icon={Lock} onClick={onLock}>Lock</Button>
        <Button variant="ghost" size="icon" icon={theme === 'dark' ? Sun : Moon} onClick={onToggleTheme} title="Toggle theme" />
      </div>
    </aside>
  );
}
