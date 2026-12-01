import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Download, Eraser, Pause, Play, Search, WrapText } from 'lucide-react';
import { getSocket } from '../../lib/socket.js';

const MAX_LINES = 5000;

function lineClass(line) {
  if (/\b(emerg|alert|crit(ical)?|fatal|error|err|exception|failed|failure|panic|denied)\b|\[error\]|\.ERROR:|" 5\d\d /i.test(line)) return 'text-[#f87171]';
  if (/\b(warn(ing)?|notice|deprecated)\b|\[warn\]|\.WARNING:|" 4\d\d /i.test(line)) return 'text-[#facc15]';
  if (/\b(debug|trace)\b|\.DEBUG:/i.test(line)) return 'text-[#6b7487]';
  return '';
}

function highlight(line, term) {
  if (!term) return line;
  const i = line.toLowerCase().indexOf(term);
  if (i < 0) return line;
  return (
    <>
      {line.slice(0, i)}
      <mark className="rounded-sm bg-[#facc15]/40 text-inherit">{line.slice(i, i + term.length)}</mark>
      {highlight(line.slice(i + term.length), term)}
    </>
  );
}

let streamCounter = 0;

// Shows a log (file or systemd journal) and optionally follows it live.
// source: { type: 'file', path } | { type: 'journal', unit? }
export default function LogViewer({ serverId, source, title, downloadUrl, compact = false }) {
  const [lines, setLines] = useState([]);
  const [count, setCount] = useState(200);
  const [follow, setFollow] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [filter, setFilter] = useState('');
  const [onlyMatches, setOnlyMatches] = useState(true);
  const [status, setStatus] = useState('loading'); // loading | live | done | error
  const [error, setError] = useState('');
  const [atBottom, setAtBottom] = useState(true);
  const boxRef = useRef(null);
  const buffer = useRef({ lines: [], partial: '' });
  const sourceKey = JSON.stringify(source);

  useEffect(() => {
    const socket = getSocket();
    const streamId = `log${++streamCounter}-${Math.random().toString(36).slice(2, 8)}`;
    buffer.current = { lines: [], partial: '' };
    setLines([]);
    setError('');
    setStatus('loading');
    let frame = null;

    const flush = () => {
      frame = null;
      setLines(buffer.current.lines.slice());
    };
    const onData = ({ streamId: sid, data }) => {
      if (sid !== streamId) return;
      const b = buffer.current;
      const parts = (b.partial + data).split('\n');
      b.partial = parts.pop();
      b.lines.push(...parts);
      if (b.lines.length > MAX_LINES) b.lines.splice(0, b.lines.length - MAX_LINES);
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const onEnd = ({ streamId: sid }) => {
      if (sid !== streamId) return;
      const b = buffer.current;
      if (b.partial) {
        b.lines.push(b.partial);
        b.partial = '';
      }
      flush();
      setStatus((s) => (s === 'error' ? s : 'done'));
    };
    socket.on('logs:data', onData);
    socket.on('logs:end', onEnd);
    const start = () => socket.emit('logs:start', { serverId, streamId, source, lines: count, follow }, (res) => {
      if (res?.error) {
        setStatus('error');
        setError(res.error);
      } else setStatus(follow ? 'live' : 'loading');
    });
    start();

    return () => {
      socket.emit('logs:stop', { streamId });
      socket.off('logs:data', onData);
      socket.off('logs:end', onEnd);
      if (frame) cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, sourceKey, count, follow]);

  const term = filter.trim().toLowerCase();
  const shown = useMemo(() => (term && onlyMatches ? lines.filter((l) => l.toLowerCase().includes(term)) : lines), [lines, term, onlyMatches]);

  // Stick to the bottom while new lines arrive, unless the user scrolled up.
  useEffect(() => {
    const el = boxRef.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [shown, atBottom]);

  function onScroll() {
    const el = boxRef.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  }

  function downloadBuffer() {
    const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(title || 'log').replace(/[^\w.-]+/g, '_')}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const btn = 'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition hover:bg-white/10 disabled:opacity-40';

  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-[#1b2130] bg-[#0b0e14] text-[#d6dbe5]">
      <div className="flex flex-wrap items-center gap-1 border-b border-[#1b2130] bg-[#0f131b] px-2 py-1.5">
        {title && !compact && <span className="mr-2 truncate font-mono text-xs text-[#8a93a6]">{title}</span>}
        <span className={`mr-1 flex items-center gap-1.5 text-xs ${status === 'live' ? 'text-[#4ade80]' : status === 'error' ? 'text-[#f87171]' : 'text-[#8a93a6]'}`}>
          <span className={`size-1.5 rounded-full ${status === 'live' ? 'animate-pulse bg-[#4ade80]' : status === 'error' ? 'bg-[#f87171]' : 'bg-[#5b6478]'}`} />
          {status === 'live' ? 'Live' : status === 'error' ? 'Error' : status === 'done' ? 'Paused' : 'Loading…'}
        </span>
        <button className={btn} onClick={() => setFollow((f) => !f)} title={follow ? 'Stop following' : 'Follow live'}>
          {follow ? <Pause className="size-3.5" /> : <Play className="size-3.5" />} {follow ? 'Pause' : 'Live'}
        </button>
        <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="h-7 rounded-md border border-[#252c3a] bg-transparent px-1.5 text-xs outline-none" title="Lines to load">
          {[100, 200, 500, 1000, 5000].map((n) => <option key={n} value={n} className="bg-[#121620]">last {n}</option>)}
        </select>
        <div className="relative ml-1 min-w-32 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[#5b6478]" />
          <input
            className="h-7 w-full rounded-md border border-[#252c3a] bg-transparent pr-2 pl-7 text-xs outline-none placeholder:text-[#5b6478] focus:border-[#4f8cff]"
            placeholder="Filter lines…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        {term && (
          <label className="flex items-center gap-1 text-xs text-[#8a93a6]">
            <input type="checkbox" checked={onlyMatches} onChange={(e) => setOnlyMatches(e.target.checked)} className="accent-[#4f8cff]" /> only matches
          </label>
        )}
        <button className={`${btn} ${wrap ? 'bg-white/10' : ''}`} onClick={() => setWrap((w) => !w)} title="Wrap long lines"><WrapText className="size-3.5" /></button>
        <button className={btn} onClick={() => { buffer.current.lines = []; setLines([]); }} title="Clear screen"><Eraser className="size-3.5" /></button>
        {downloadUrl ? (
          <a className={btn} href={downloadUrl} download title="Download the whole file"><Download className="size-3.5" /></a>
        ) : (
          <button className={btn} onClick={downloadBuffer} title="Download what's shown"><Download className="size-3.5" /></button>
        )}
      </div>

      <div ref={boxRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[12.5px] leading-[1.55]">
        {error && <div className="text-[#f87171]">{error}</div>}
        {!error && shown.length === 0 && status !== 'loading' && (
          <div className="text-[#5b6478]">{term ? 'No lines match your filter.' : follow ? 'Waiting for new lines…' : 'This log is empty.'}</div>
        )}
        {shown.map((line, i) => (
          <div key={i} className={`${wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'} ${lineClass(line)}`}>
            {highlight(line, term) || ' '}
          </div>
        ))}
      </div>

      {!atBottom && (
        <button
          className="absolute right-6 bottom-6 flex items-center gap-1.5 rounded-full bg-[#4f8cff] px-3 py-1.5 text-xs font-medium text-white shadow-lg"
          onClick={() => {
            setAtBottom(true);
            const el = boxRef.current;
            if (el) el.scrollTop = el.scrollHeight;
          }}
        >
          <ArrowDownToLine className="size-3.5" /> Jump to latest
        </button>
      )}
    </div>
  );
}
