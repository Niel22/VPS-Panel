import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, HeartPulse, Layers, Loader2, Plus, Power, RotateCcw, Save, ShieldCheck, X, Zap } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Badge, Button, ErrorNote } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';
import { StepList, TaskOutput, useTask } from './useTask.jsx';

const fmtRelease = (name) => {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
  if (!m) return name;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

function Settings({ server, record, settings, onSaved }) {
  const [url, setUrl] = useState(settings.health?.url || '');
  const [host, setHost] = useState(settings.health?.host || '');
  const [expect, setExpect] = useState(settings.health?.expect || 'ok');
  const [keep, setKeep] = useState(settings.keep);
  const [shared, setShared] = useState(settings.shared);
  const [add, setAdd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true);
    setError('');
    try {
      await api.put(`/api/servers/${server.id}/releases/settings`, { ...record, keep, shared, health: url.trim() ? { url: url.trim(), host: host.trim(), expect } : null });
      toast.success('Release settings saved');
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-lg border border-line p-3.5">
      <div>
        <div className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-medium"><HeartPulse className="size-3.5 text-accent" /> Health check after going live</div>
        <div className="grid grid-cols-[1fr_170px] gap-2">
          <input className="input font-mono text-[12px]" placeholder={record.kind === 'node' ? 'http://127.0.0.1:3000/' : 'http://127.0.0.1/up'} value={url} onChange={(e) => setUrl(e.target.value)} />
          <input className="input font-mono text-[12px]" placeholder="Host header (domain)" value={host} onChange={(e) => setHost(e.target.value)} />
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <select className="input !h-7 !w-auto text-[12px]" value={expect} onChange={(e) => setExpect(e.target.value)}>
            <option value="ok">Pass on any response that isn’t a server error (5xx)</option>
            <option value="success">Pass only on 2xx / 3xx</option>
          </select>
        </div>
        <p className="mt-1.5 text-[11.5px] text-muted">
          {record.kind === 'node'
            ? 'PM2 is always checked (the app must stay online). Add a URL to also check that it answers requests.'
            : 'Laravel 11+ apps have a built-in /up route. Fill in the Host header with your domain so Nginx routes the request to this site.'}
          {' '}If the check fails, Serverly switches back to the previous release automatically.
        </p>
      </div>

      <div>
        <div className="mb-1.5 text-[12.5px] font-medium">Shared between releases</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {shared.map((p) => (
            <span key={p} className="flex items-center gap-1 rounded-md border border-line bg-panel-2 px-2 py-0.5 font-mono text-[11.5px]">
              {p}<button onClick={() => setShared((s) => s.filter((x) => x !== p))} className="text-muted hover:text-bad"><X className="size-3" /></button>
            </span>
          ))}
          <form onSubmit={(e) => { e.preventDefault(); if (add.trim()) { setShared((s) => [...new Set([...s, add.trim()])]); setAdd(''); } }} className="flex items-center gap-1">
            <input className="input !h-6 !w-40 font-mono text-[11.5px]" placeholder="public/uploads" value={add} onChange={(e) => setAdd(e.target.value)} />
            <Button size="xs" type="submit" icon={Plus} disabled={!add.trim()} />
          </form>
        </div>
        <p className="mt-1.5 text-[11.5px] text-muted">Files and folders that must survive every deploy — settings, uploads, logs. They live once in <code>shared/</code> and are linked into each release.</p>
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[12.5px] font-medium">Keep</span>
        <select className="input !h-7 !w-auto text-[12px]" value={keep} onChange={(e) => setKeep(Number(e.target.value))}>
          {[2, 3, 5, 8, 10].map((n) => <option key={n} value={n}>{n} releases</option>)}
        </select>
        <span className="text-[11.5px] text-muted">for instant rollback</span>
        <span className="flex-1" />
        <Button size="sm" icon={Save} loading={busy} onClick={save}>Save settings</Button>
      </div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

// Zero-downtime releases: turn on/off, instant rollback, settings.
export default function ReleasesView({ server, record, cwd, runAs, onChanged }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(null); // { kind: 'enable'|'disable'|'activate', release? }
  const [running, setRunning] = useState(null); // { title, steps }
  const output = useRef(null);
  const task = useTask(server.id, output);
  const base = `/api/servers/${server.id}/releases`;

  const load = useCallback(() => {
    api.get(`${base}/status?path=${encodeURIComponent(cwd)}&kind=${record.kind}&key=${encodeURIComponent(record.key)}`)
      .then((s) => { setState(s); setError(''); })
      .catch((e) => setError(e.message));
  }, [base, cwd, record.kind, record.key]);
  useEffect(() => { load(); }, [load]);

  async function runPlan(title, url, body, meta) {
    try {
      const plan = await api.post(url, { path: cwd, ...record, runAs, ...body });
      setRunning({ title, steps: plan.steps });
      const r = await task.run(plan.cwd, plan.steps, { runAs: plan.runAs || runAs || undefined, record: meta ? record : undefined, meta });
      if (r.ok) toast.success(`${title}: done`);
      else if (!r.cancelled) toast.error(`${title} failed — see the output`);
      load();
      onChanged?.();
    } catch (e) {
      toast.error(e.message);
    }
  }

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!state) return <Loader2 className="m-4 size-4 animate-spin text-muted" />;

  return (
    <div className="space-y-4">
      {running && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-medium">{running.title}</span>
            {task.running ? <Button size="xs" variant="danger" onClick={task.cancel}>Cancel</Button> : <Button size="xs" variant="ghost" icon={X} onClick={() => setRunning(null)}>Close</Button>}
          </div>
          <StepList steps={running.steps} statuses={task.statuses} />
          <TaskOutput ref={output} className="h-56" />
        </div>
      )}
      {!running && <TaskOutput ref={output} className="hidden" />}

      {!state.enabled ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-accent/25 bg-accent/5 p-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold"><Zap className="size-4 text-accent" /> Zero-downtime deploys</div>
            <ul className="mt-2 space-y-1.5 text-[12.5px] text-muted">
              <li className="flex gap-2"><Layers className="mt-0.5 size-3.5 shrink-0 text-accent" /> Each deploy builds in a <b className="text-fg">new folder</b> while the live site keeps running — visitors never see a half-updated app.</li>
              <li className="flex gap-2"><Zap className="mt-0.5 size-3.5 shrink-0 text-accent" /> Going live is <b className="text-fg">one instant switch</b>. A failed build changes nothing.</li>
              <li className="flex gap-2"><HeartPulse className="mt-0.5 size-3.5 shrink-0 text-accent" /> A <b className="text-fg">health check</b> runs after the switch and rolls back automatically if the app is broken.</li>
              <li className="flex gap-2"><RotateCcw className="mt-0.5 size-3.5 shrink-0 text-accent" /> <b className="text-fg">Instant rollback</b> to any of the last releases — no rebuild.</li>
            </ul>
            <p className="mt-3 text-[12px] text-muted">
              <code>{cwd}</code> becomes a link to the live release, so Nginx, PM2, cron and workers keep working unchanged. Releases are stored in <code>{state.base}</code>.
            </p>
          </div>
          <Settings server={server} record={record} settings={state.settings} onSaved={load} />
          <div className="flex justify-end">
            <Button variant="primary" icon={Zap} disabled={task.running} onClick={() => setConfirm({ kind: 'enable' })}>Turn on zero-downtime deploys</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg border border-ok/25 bg-ok/5 px-3 py-2.5 text-[13px]">
            <ShieldCheck className="size-4 text-ok" />
            <span className="flex-1">Zero-downtime deploys are on · {state.releases.length} release{state.releases.length === 1 ? '' : 's'} kept{state.size ? ` · ${state.size}` : ''}</span>
            {!state.settings.health && record.kind === 'laravel' && <Badge tone="warn">no health check set</Badge>}
          </div>

          <div>
            <div className="mb-1.5 text-[12px] font-medium text-muted">Releases</div>
            <div className="divide-y divide-line rounded-lg border border-line">
              {state.releases.map((r) => (
                <div key={r.name} className="flex items-center gap-3 px-3 py-2.5">
                  {r.current ? <CheckCircle2 className="size-4 shrink-0 text-ok" /> : <Layers className={`size-4 shrink-0 ${r.wentLive ? 'text-faint' : 'text-warn'}`} />}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[13px]">
                      <span className="font-medium">{fmtRelease(r.name)}</span>
                      {r.current && <Badge tone="ok">live</Badge>}
                      {r.previous && <Badge>previous</Badge>}
                      {r.name.endsWith('initial') && <Badge>first</Badge>}
                      {!r.wentLive && <Badge tone="warn">didn’t go live</Badge>}
                    </div>
                    <div className="truncate text-[11.5px] text-muted">
                      {r.branch && r.branch !== '-' ? `${r.branch} · ` : ''}<code className="!bg-transparent !p-0">{r.short}</code> {r.subject}
                    </div>
                  </div>
                  {!r.current && r.wentLive && (
                    <Button size="sm" variant={r.previous ? 'secondary' : 'ghost'} icon={RotateCcw} disabled={task.running} onClick={() => setConfirm({ kind: 'activate', release: r })}>
                      {r.name > state.current ? 'Switch to' : 'Roll back'}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <Settings server={server} record={record} settings={state.settings} onSaved={load} />

          <div className="flex justify-end">
            <Button size="sm" variant="ghost" icon={Power} disabled={task.running} onClick={() => setConfirm({ kind: 'disable' })}>Turn off zero-downtime deploys…</Button>
          </div>
        </div>
      )}

      {confirm?.kind === 'enable' && (
        <ConfirmModal title="Turn on zero-downtime deploys?" confirmText="Turn on" onClose={() => setConfirm(null)}
          onConfirm={async () => { setTimeout(() => runPlan('Turn on zero-downtime deploys', `${base}/enable-plan`, { shared: state.settings.shared })); }}>
          <p>Serverly will:</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>create <code>{state.base}</code> with a copy of the Git repository,</li>
            <li>move the current code there as the first release (an instant rename — the site stays up),</li>
            <li>put a link at <code>{cwd}</code> pointing to the live release,</li>
            <li>move {state.settings.shared.map((p) => <code key={p} className="mx-0.5">{p}</code>)} into <code>shared/</code> so they survive deploys.</li>
          </ol>
          <p>You can turn it off again at any time.</p>
        </ConfirmModal>
      )}
      {confirm?.kind === 'activate' && (
        <ConfirmModal title={`Make ${fmtRelease(confirm.release.name)} live?`} confirmText={confirm.release.name > state.current ? 'Switch now' : 'Roll back now'} onClose={() => setConfirm(null)}
          onConfirm={async () => { setTimeout(() => runPlan(`Switch to ${fmtRelease(confirm.release.name)}`, `${base}/activate-plan`, { release: confirm.release.name }, { ref: { type: 'rollback', value: confirm.release.name }, from: null })); }}>
          <p>Switches the live app to <code>{confirm.release.short}</code> {confirm.release.subject} instantly — no rebuild — then reloads the app{state.settings.health || record.kind === 'node' ? ' and runs the health check' : ''}.</p>
          <p>Database migrations are <b className="text-fg">not</b> reversed. If the newer release changed the database, roll back the migration too (Laravel → Artisan).</p>
        </ConfirmModal>
      )}
      {confirm?.kind === 'disable' && (
        <ConfirmModal title="Turn off zero-downtime deploys?" danger confirmText="Turn off" onClose={() => setConfirm(null)}
          onConfirm={async () => { setTimeout(() => runPlan('Turn off zero-downtime deploys', `${base}/disable-plan`, {})); }}>
          <p>The live release becomes a normal folder at <code>{cwd}</code> again (with shared files moved back), and deploys update it in place. Old releases are kept in a renamed folder until you delete them.</p>
        </ConfirmModal>
      )}
    </div>
  );
}
