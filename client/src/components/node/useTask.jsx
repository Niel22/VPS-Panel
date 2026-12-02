import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { CheckCircle2, CircleDashed, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { getSocket } from '../../lib/socket.js';

// Read-only terminal that shows command output with colors and progress bars.
export const TaskOutput = forwardRef(function TaskOutput({ className = '' }, ref) {
  const host = useRef(null);
  const term = useRef(null);
  const fit = useRef(null);

  useEffect(() => {
    const t = new XTerm({
      theme: { background: '#0b0b0e', foreground: '#d6dbe5', cursor: '#0b0b0e' },
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, Menlo, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.2,
      convertEol: true,
      disableStdin: true,
      cursorStyle: 'bar',
      scrollback: 10000,
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current);
    term.current = t;
    fit.current = f;
    const ro = new ResizeObserver(() => host.current?.offsetWidth && f.fit());
    ro.observe(host.current);
    return () => {
      ro.disconnect();
      t.dispose();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    write: (d) => term.current?.write(d),
    clear: () => term.current?.reset(),
  }), []);

  return <div ref={host} className={`min-h-0 overflow-hidden rounded-lg bg-[#0b0b0e] p-2 ${className}`} />;
});

export function StepList({ steps, statuses }) {
  return (
    <ol className="space-y-1">
      {steps.map((s, i) => {
        const st = statuses[i] || {};
        const Icon = { running: Loader2, ok: CheckCircle2, failed: XCircle, cancelled: MinusCircle }[st.status] || CircleDashed;
        const color = { running: 'text-accent animate-spin', ok: 'text-ok', failed: 'text-bad', cancelled: 'text-warn' }[st.status] || 'text-muted/60';
        return (
          <li key={i} className="flex items-center gap-2 text-sm">
            <Icon className={`size-4 shrink-0 ${color}`} />
            <span className={`min-w-0 flex-1 truncate ${st.status ? '' : 'text-muted'}`}>{s.label}</span>
            {st.duration != null && <span className="text-xs text-muted tabular-nums">{(st.duration / 1000).toFixed(1)}s</span>}
          </li>
        );
      })}
    </ol>
  );
}

let counter = 0;

// Runs a list of steps on the server over the socket.
export function useTask(serverId, outputRef) {
  const [running, setRunning] = useState(false);
  const [statuses, setStatuses] = useState({});
  const [result, setResult] = useState(null);
  const taskId = useRef(null);
  const resolver = useRef(null);

  useEffect(() => {
    const socket = getSocket();
    const onOutput = ({ taskId: id, data }) => id === taskId.current && outputRef.current?.write(data);
    const onStep = ({ taskId: id, index, status, duration }) => {
      if (id === taskId.current) setStatuses((s) => ({ ...s, [index]: { status, duration } }));
    };
    const onDone = (msg) => {
      if (msg.taskId !== taskId.current) return;
      setRunning(false);
      setResult(msg);
      resolver.current?.(msg);
    };
    socket.on('task:output', onOutput);
    socket.on('task:step', onStep);
    socket.on('task:done', onDone);
    return () => {
      socket.off('task:output', onOutput);
      socket.off('task:step', onStep);
      socket.off('task:done', onDone);
      if (taskId.current) socket.emit('task:cancel', { taskId: taskId.current });
    };
  }, [outputRef]);

  // opts: { record: { kind, key }, runAs }
  const run = useCallback((cwd, steps, opts = {}) => new Promise((resolve) => {
    const id = `task${++counter}-${Date.now()}`;
    taskId.current = id;
    resolver.current = resolve;
    setStatuses({});
    setResult(null);
    setRunning(true);
    outputRef.current?.clear();
    getSocket().emit('task:run', { serverId, taskId: id, cwd, steps, record: opts.record, runAs: opts.runAs, meta: opts.meta }, (ack) => {
      if (ack?.error) {
        setRunning(false);
        const r = { ok: false, error: ack.error };
        setResult(r);
        outputRef.current?.write(`\x1b[31m${ack.error}\x1b[0m\r\n`);
        resolve(r);
      }
    });
  }), [serverId, outputRef]);

  const cancel = useCallback(() => {
    if (taskId.current) getSocket().emit('task:cancel', { taskId: taskId.current });
  }, []);

  return { run, cancel, running, statuses, result };
}
