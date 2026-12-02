import { useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, LayoutGrid, Lock, Moon, Plug, Plus, Search, SquareTerminal, Unplug } from 'lucide-react';
import { SECTIONS } from '../../lib/nav.js';
import { StatusDot } from '../ui.jsx';
import { ServerAvatar } from '../Sidebar.jsx';

// Ctrl/⌘+K: jump to any server or section, or run a quick action.
export default function CommandPalette({ servers, active, onClose, actions }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => inputRef.current?.focus(), []);

  const items = useMemo(() => {
    const list = [];
    if (active) {
      for (const s of SECTIONS) list.push({ group: active.name, label: s.label, hint: s.desc, icon: s.icon, run: () => actions.section(s.id) });
      if (active.status === 'connected') list.push({ group: active.name, label: 'Open terminal', hint: 'Ctrl `', icon: SquareTerminal, run: actions.terminal });
    }
    for (const s of servers) {
      if (s.id === active?.id) continue;
      list.push({ group: 'Servers', label: s.name, hint: s.host, server: s, run: () => actions.server(s.id) });
    }
    list.push({ group: 'General', label: 'All servers', icon: LayoutGrid, run: actions.home });
    list.push({ group: 'General', label: 'Add a server', icon: Plus, run: actions.add });
    if (active) {
      list.push(active.status === 'connected'
        ? { group: 'General', label: `Disconnect ${active.name}`, icon: Unplug, run: actions.disconnect }
        : { group: 'General', label: `Connect ${active.name}`, icon: Plug, run: actions.connect });
    }
    list.push({ group: 'General', label: 'Switch light / dark theme', icon: Moon, run: actions.theme });
    list.push({ group: 'General', label: 'Lock Serverly', icon: Lock, run: actions.lock });
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return words.length ? list.filter((i) => words.every((w) => `${i.label} ${i.hint || ''} ${i.group}`.toLowerCase().includes(w))) : list;
  }, [servers, active, query, actions]);

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  function onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && items[index]) { e.preventDefault(); onClose(); items[index].run(); }
    else if (e.key === 'Escape') onClose();
  }

  let lastGroup = null;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 p-4 pt-[14vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-panel shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="size-4 text-muted" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search servers, sections and actions…"
            className="h-12 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
          />
          <span className="kbd">Esc</span>
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-1.5">
          {items.length === 0 && <div className="px-3 py-8 text-center text-[13px] text-muted">Nothing matches “{query}”.</div>}
          {items.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null;
            lastGroup = item.group;
            const Icon = item.icon;
            return (
              <div key={`${item.group}-${item.label}`}>
                {header && <div className="px-2.5 pt-2.5 pb-1 text-[10.5px] font-semibold tracking-[0.06em] text-faint uppercase">{header}</div>}
                <button
                  data-i={i}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => { onClose(); item.run(); }}
                  className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left ${i === index ? 'bg-panel-3' : ''}`}
                >
                  {item.server ? <ServerAvatar server={item.server} size={20} /> : <Icon className="size-4 text-muted" />}
                  <span className="text-[13px] font-medium">{item.label}</span>
                  {item.server && <StatusDot status={item.server.status} />}
                  <span className="min-w-0 flex-1 truncate text-right text-[12px] text-faint">{item.hint}</span>
                  {i === index && <CornerDownLeft className="size-3.5 text-muted" />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
