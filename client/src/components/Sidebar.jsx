import { useEffect, useRef, useState } from 'react';
import { Check, ChevronsUpDown, LayoutGrid, Lock, Moon, Plus, Search, Server, SquareTerminal, Sun } from 'lucide-react';
import { BRAND, MOD, SECTIONS, emit } from '../lib/nav.js';
import { StatusDot } from './ui.jsx';

export function ServerAvatar({ server, size = 28, className = '' }) {
  const color = server.color || 'var(--accent)';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-semibold ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.4,
        color,
        background: `color-mix(in srgb, ${color} 14%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 30%, transparent)`,
      }}
    >
      {server.name.replace(/[^a-z0-9]/gi, '').slice(0, 2).toUpperCase() || 'S'}
    </span>
  );
}

function NavItem({ icon: Icon, label, active, onClick, hint, badge, disabled }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors disabled:opacity-40 ${
        active ? 'bg-panel-3 font-medium text-fg' : 'text-muted hover:bg-panel-2 hover:text-fg'
      }`}
    >
      <Icon className={`size-4 shrink-0 ${active ? 'text-accent' : ''}`} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
      {hint && <span className="kbd opacity-0 transition group-hover:opacity-100">{hint}</span>}
    </button>
  );
}

function ServerSwitcher({ servers, active, onSelect, onHome, onAdd }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    const key = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-panel px-2 py-1.5 text-left shadow-sm transition hover:border-line-strong"
      >
        <ServerAvatar server={active} size={30} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold">{active.name}</span>
            <StatusDot status={active.status} />
          </span>
          <span className="block truncate font-mono text-[11px] text-muted">{active.host}</span>
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute inset-x-0 top-full z-40 mt-1 overflow-hidden rounded-lg border border-line bg-panel shadow-xl">
          <div className="max-h-72 overflow-y-auto p-1">
            {servers.map((s) => (
              <button
                key={s.id}
                onClick={() => { onSelect(s.id); setOpen(false); }}
                className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-panel-2"
              >
                <ServerAvatar server={s} size={22} />
                <span className="min-w-0 flex-1 truncate text-[13px]">{s.name}</span>
                <StatusDot status={s.status} />
                {s.id === active.id && <Check className="size-3.5 text-accent" />}
              </button>
            ))}
          </div>
          <div className="border-t border-line p-1">
            <button onClick={() => { onHome(); setOpen(false); }} className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-muted hover:bg-panel-2 hover:text-fg">
              <LayoutGrid className="size-4" /> All servers
            </button>
            <button onClick={() => { onAdd(); setOpen(false); }} className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] text-muted hover:bg-panel-2 hover:text-fg">
              <Plus className="size-4" /> Add server
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Sidebar({ servers, active, section, onSelect, onSection, onHome, onAdd, onLock, theme, onToggleTheme }) {
  const groups = [...new Set(SECTIONS.map((s) => s.group))];
  const connected = active?.status === 'connected';

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-line bg-sidebar">
      {/* Brand */}
      <div className="flex h-12 items-center gap-2.5 px-4">
        <div className="flex size-7 items-center justify-center rounded-lg bg-accent text-accent-fg shadow-sm">
          <Server className="size-4" />
        </div>
        <span className="text-[15px] font-semibold tracking-tight">{BRAND}</span>
      </div>

      {/* Search */}
      <div className="px-3 pb-2">
        <button
          onClick={() => emit('palette')}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-line bg-panel px-2.5 text-[13px] text-faint shadow-sm transition hover:border-line-strong hover:text-muted"
        >
          <Search className="size-3.5 shrink-0" />
          <span className="flex-1 truncate text-left whitespace-nowrap">Search…</span>
          <span className="kbd">{MOD} K</span>
        </button>
      </div>

      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        <NavItem icon={LayoutGrid} label="All servers" active={!active} onClick={onHome} badge={<span className="text-[11px] text-faint tabular-nums">{servers.length}</span>} />

        {active && (
          <>
            <div className="mt-4 mb-2">
              <ServerSwitcher servers={servers} active={active} onSelect={onSelect} onHome={onHome} onAdd={onAdd} />
            </div>
            {groups.map((g) => (
              <div key={g || 'main'} className={g ? 'mt-4' : ''}>
                {g && <div className="mb-1 px-2.5 text-[10.5px] font-semibold tracking-[0.06em] text-faint uppercase">{g}</div>}
                <div className="space-y-px">
                  {SECTIONS.filter((s) => s.group === g).map((s) => (
                    <NavItem key={s.id} icon={s.icon} label={s.label} active={section === s.id} onClick={() => onSection(s.id)} />
                  ))}
                </div>
              </div>
            ))}
            <div className="mt-4 space-y-px">
              <NavItem icon={SquareTerminal} label="Terminal" disabled={!connected} onClick={() => emit('terminal', { id: active.id })} hint="Ctrl `" />
            </div>
          </>
        )}
      </nav>

      <div className="flex items-center gap-1 border-t border-line px-3 py-2">
        <button onClick={onLock} className="flex h-7 items-center gap-2 rounded-md px-2 text-[12px] text-muted transition hover:bg-panel-2 hover:text-fg">
          <Lock className="size-3.5" /> Lock
        </button>
        <span className="flex-1" />
        <button onClick={onToggleTheme} className="flex size-7 items-center justify-center rounded-md text-muted transition hover:bg-panel-2 hover:text-fg" title={theme === 'dark' ? 'Light theme' : 'Dark theme'}>
          {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
        </button>
      </div>
    </aside>
  );
}
