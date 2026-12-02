import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Maximize2, Minimize2, Plus, SquareTerminal, X } from 'lucide-react';
import Terminal from '../Terminal.jsx';

let termCounter = 0;
const newTerm = (n) => ({ id: `t${++termCounter}`, title: `Shell ${n}` });

// VS Code-style terminal panel along the bottom. Shells keep running while
// it's closed; they only start once the dock is first opened.
export default function TerminalDock({ server, open, active, onClose }) {
  const [terms, setTerms] = useState(() => [newTerm(1)]);
  const [current, setCurrent] = useState(null);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('dockHeight')) || 320);
  const [max, setMax] = useState(false);
  const [mounted, setMounted] = useState(false);
  const drag = useRef(null);
  const connected = server.status === 'connected';
  const cur = current && terms.some((t) => t.id === current) ? current : terms[0]?.id;

  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);
  useEffect(() => localStorage.setItem('dockHeight', String(Math.round(height))), [height]);

  function startDrag(e) {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev) => setHeight(Math.max(140, Math.min(window.innerHeight * 0.8, startH + (startY - ev.clientY))));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      drag.current = null;
    };
    drag.current = true;
    document.body.style.cursor = 'row-resize';
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  function add() {
    const t = newTerm(terms.length + 1);
    setTerms((ts) => [...ts, t]);
    setCurrent(t.id);
  }
  function close(id) {
    setTerms((ts) => {
      const next = ts.filter((t) => t.id !== id);
      return next.length ? next : [newTerm(1)];
    });
  }

  if (!mounted || !connected) return null;
  return (
    <div
      className="relative flex shrink-0 flex-col border-t border-[#24242c] bg-[#0b0b0e]"
      style={{ height: max ? '78%' : height, display: open ? 'flex' : 'none' }}
    >
      <div onMouseDown={startDrag} className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize" title="Drag to resize" />
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-[#1e1e25] px-2">
        {terms.map((t) => (
          <div
            key={t.id}
            onClick={() => setCurrent(t.id)}
            className={`group flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium ${cur === t.id ? 'bg-[#1c1c23] text-[#ececf1]' : 'text-[#8d8d9b] hover:text-[#ececf1]'}`}
          >
            <SquareTerminal className="size-3.5" />
            {t.title}
            <button onClick={(e) => { e.stopPropagation(); close(t.id); }} className="ml-0.5 rounded p-0.5 opacity-0 group-hover:opacity-70 hover:!opacity-100" title="Close shell">
              <X className="size-3" />
            </button>
          </div>
        ))}
        <button onClick={add} className="flex size-7 items-center justify-center rounded-md text-[#8d8d9b] hover:bg-[#1c1c23] hover:text-white" title="New shell">
          <Plus className="size-3.5" />
        </button>
        <span className="ml-2 truncate font-mono text-[11px] text-[#5d5d6a]">{server.username}@{server.host}</span>
        <span className="flex-1" />
        <button onClick={() => setMax((m) => !m)} className="flex size-7 items-center justify-center rounded-md text-[#8d8d9b] hover:bg-[#1c1c23] hover:text-white" title={max ? 'Restore' : 'Maximize'}>
          {max ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
        </button>
        <button onClick={onClose} className="flex size-7 items-center justify-center rounded-md text-[#8d8d9b] hover:bg-[#1c1c23] hover:text-white" title="Hide (Ctrl+`)">
          <ChevronDown className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1">
        {terms.map((t) => (
          <Terminal key={t.id} serverId={server.id} termId={t.id} connected={connected} visible={open && active && cur === t.id} />
        ))}
      </div>
    </div>
  );
}
