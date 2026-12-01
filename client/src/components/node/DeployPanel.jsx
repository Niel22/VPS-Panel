import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, Plus, Rocket, Save, Square, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Button } from '../ui.jsx';
import { toast } from '../dialogs.jsx';
import { StepList, TaskOutput, useTask } from './useTask.jsx';

function ago(ts) {
  if (!ts) return '';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleString();
}

// Per-app deploy pipeline: editable steps + one-click run with live output.
export default function DeployPanel({ server, app, onDeployed }) {
  const [config, setConfig] = useState(null);
  const [steps, setSteps] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showOutput, setShowOutput] = useState(false);
  const output = useRef(null);
  const task = useTask(server.id, output);
  const base = `/api/servers/${server.id}/node`;

  useEffect(() => {
    setConfig(null);
    api.get(`${base}/deploy-config?app=${encodeURIComponent(app.name)}&cwd=${encodeURIComponent(app.cwd)}`)
      .then((c) => {
        setConfig(c);
        setSteps(c.steps);
        setDirty(!c.saved);
      })
      .catch((e) => setError(e.message));
  }, [base, app.name, app.cwd]);

  const update = (i, patch) => {
    setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
    setDirty(true);
  };
  const move = (i, d) => {
    setSteps((s) => {
      const n = [...s];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });
    setDirty(true);
  };

  async function save() {
    setSaving(true);
    try {
      const c = await api.put(`${base}/deploy-config`, { app: app.name, cwd: config.cwd, steps });
      setConfig(c);
      setDirty(false);
      return true;
    } catch (e) {
      toast.error(e.message);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function deploy() {
    if (dirty && !(await save())) return;
    setShowOutput(true);
    const r = await task.run(config.cwd, steps.filter((s) => s.enabled), app.name);
    if (r.ok) toast.success(`${app.name} deployed`);
    else if (r.cancelled) toast.info('Deploy cancelled');
    else toast.error(`Deploy failed${r.failedStep != null ? ` at "${steps.filter((s) => s.enabled)[r.failedStep]?.label}"` : ''}`);
    api.get(`${base}/deploy-config?app=${encodeURIComponent(app.name)}&cwd=${encodeURIComponent(app.cwd)}`).then(setConfig).catch(() => {});
    onDeployed?.();
  }

  if (error) return <div className="p-4 text-sm text-bad">{error}</div>;
  if (!config) return <div className="p-4"><Loader2 className="size-4 animate-spin text-muted" /></div>;

  const enabled = steps.filter((s) => s.enabled);
  const last = config.lastDeploy;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 text-sm">
          <div className="truncate font-mono text-xs text-muted">in {config.cwd}</div>
          {last && (
            <div className={`text-xs ${last.ok ? 'text-ok' : 'text-bad'}`}>
              Last deploy {ago(last.at)}: {last.ok ? `succeeded in ${(last.duration / 1000).toFixed(0)}s` : last.cancelled ? 'cancelled' : 'failed'}
            </div>
          )}
        </div>
        {task.running ? (
          <Button variant="danger" icon={Square} onClick={task.cancel}>Cancel</Button>
        ) : (
          <>
            <Button size="sm" icon={Save} loading={saving} disabled={!dirty} onClick={save}>Save steps</Button>
            <Button variant="primary" icon={Rocket} disabled={!enabled.length} onClick={deploy}>Deploy now</Button>
          </>
        )}
      </div>

      {!showOutput ? (
        <div className="space-y-2">
          <p className="text-xs text-muted">These commands run one after another in the app folder. If one fails, the rest are skipped and your running app keeps going.</p>
          {steps.map((s, i) => (
            <div key={i} className="flex items-start gap-2 rounded-lg border border-line bg-panel-2/50 p-2">
              <input type="checkbox" className="mt-2 size-4 accent-[var(--accent)]" checked={s.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} title="Run this step" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <input className="input !py-1 !text-xs font-medium" value={s.label} onChange={(e) => update(i, { label: e.target.value })} />
                <input className="input !py-1 font-mono !text-xs" value={s.command} onChange={(e) => update(i, { command: e.target.value })} spellCheck={false} />
              </div>
              <div className="flex flex-col">
                <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" /></button>
                <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" /></button>
                <button className="rounded p-0.5 text-muted hover:text-bad" onClick={() => { setSteps((x) => x.filter((_, j) => j !== i)); setDirty(true); }}><Trash2 className="size-3.5" /></button>
              </div>
            </div>
          ))}
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => { setSteps((s) => [...s, { label: 'New step', command: '', enabled: true }]); setDirty(true); }}>Add step</Button>
        </div>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <StepList steps={enabled} statuses={task.statuses} />
          {!task.running && <Button size="sm" variant="ghost" onClick={() => setShowOutput(false)}>Edit steps</Button>}
        </div>
      )}
      {/* Always mounted so output is never lost while switching views. */}
      <TaskOutput ref={output} className={showOutput ? 'min-h-[260px] flex-1' : 'hidden'} />
    </div>
  );
}
