import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, ChevronDown, ChevronRight, CircleSlash, Database, FileWarning,
  Bot, GitBranch, GitCommitHorizontal, History, Layers, Loader2, Zap, Package, Pencil, Plus, RefreshCw, Rocket, RotateCcw, ScrollText, Square,
  Trash2, Undo2, XCircle,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { ago, secs } from '../../lib/format.js';
import { Badge, Button, ErrorNote, Modal, Segmented } from '../ui.jsx';
import { toast } from '../dialogs.jsx';
import { StepList, TaskOutput, useTask } from './useTask.jsx';
import ReleasesView from './ReleasesView.jsx';
import AutomationView, { desktopNotice } from './AutomationView.jsx';

const INSTALL_RE = /^(npm (ci|install)|yarn( install)?|pnpm (i|install)|bun install|composer install)( [^&|;]*)?$/;
const isInstall = (s) => s.when === 'deps' || (s.when !== 'always' && INSTALL_RE.test((s.command || '').trim()));

function CommitRow({ c, tone }) {
  return (
    <div className="flex items-center gap-2.5 py-1.5 text-[12.5px]">
      <GitCommitHorizontal className={`size-3.5 shrink-0 ${tone === 'bad' ? 'text-bad' : 'text-accent'}`} />
      <code className="shrink-0 !bg-transparent !p-0 text-[11.5px] text-muted">{c.short}</code>
      <span className={`min-w-0 flex-1 truncate ${tone === 'bad' ? 'text-muted line-through decoration-bad/40' : ''}`}>{c.subject}</span>
      <span className="shrink-0 text-[11.5px] text-faint">{c.author} · {c.ago}</span>
    </div>
  );
}

function LogModal({ entry, onClose }) {
  const out = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => out.current?.write(entry.log.replace(/\r?\n/g, '\r\n')), 50);
    return () => clearTimeout(t);
  }, [entry]);
  return (
    <Modal title={`Deploy ${entry.ok ? 'succeeded' : entry.cancelled ? 'cancelled' : 'failed'} · ${new Date(entry.at).toLocaleString()}`} width="max-w-4xl" onClose={onClose}
      description={entry.from && entry.to ? `${entry.from.short} → ${entry.to.short} · ${entry.to.subject} · ${secs(entry.duration)}` : secs(entry.duration)}>
      <TaskOutput ref={out} className="h-[60vh]" />
    </Modal>
  );
}

function HistoryView({ server, record, onRedeploy }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(null);
  const base = `/api/servers/${server.id}/deploy/history`;
  const qs = `kind=${record.kind}&key=${encodeURIComponent(record.key)}`;
  useEffect(() => {
    api.get(`${base}?${qs}`).then(setList).catch(() => setList([]));
  }, [base, qs]);
  async function view(e) {
    try {
      setOpen(await api.get(`${base}/${e.id}?${qs}`));
    } catch (err) {
      toast.error(err.message);
    }
  }
  if (!list) return <Loader2 className="m-4 size-4 animate-spin text-muted" />;
  if (!list.length) return <p className="px-1 py-8 text-center text-[13px] text-muted">No deploys recorded yet. Every deploy from now on is listed here with its full log.</p>;
  return (
    <div className="divide-y divide-line rounded-lg border border-line">
      {list.map((e, i) => {
        const Icon = e.ok ? CheckCircle2 : e.cancelled ? CircleSlash : XCircle;
        const tone = e.ok ? 'text-ok' : e.cancelled ? 'text-warn' : 'text-bad';
        return (
          <div key={e.id} className="flex items-center gap-3 px-3 py-2.5">
            <Icon className={`size-4 shrink-0 ${tone}`} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[13px]">
                {e.from && e.to && e.from.short !== e.to.short ? (
                  <span className="shrink-0 font-mono text-[12px] text-muted">{e.from.short} → <span className="text-fg">{e.to.short}</span></span>
                ) : e.to ? <span className="shrink-0 font-mono text-[12px]">{e.to.short}</span> : null}
                <span className="truncate">{e.to?.subject || (e.ok ? 'Deployed' : 'Deploy failed')}</span>
                {i === 0 && e.ok && <Badge tone="ok">live</Badge>}
                {e.auto && <Badge tone="accent" icon={Bot}>auto</Badge>}
                {e.ref?.type === 'rollback' && <Badge>rollback</Badge>}
              </div>
              <div className="truncate text-[11.5px] text-faint">
                {ago(e.at)} · {secs(e.duration)}{e.ref?.type === 'commit' ? ` · pinned to ${e.ref.value}` : e.ref?.type === 'branch' ? ` · branch ${e.ref.value}` : ''}
                {e.skipped?.length ? ` · ${e.skipped.length} step${e.skipped.length > 1 ? 's' : ''} skipped` : ''}{!e.ok && e.failedStep != null && e.steps?.[e.failedStep] ? ` · failed at “${e.steps[e.failedStep].label}”` : !e.ok && e.failedLabel ? ` · failed at “${e.failedLabel}”` : ''}
              </div>
            </div>
            <Button size="sm" variant="ghost" icon={ScrollText} onClick={() => view(e)}>Log</Button>
            {e.to && i > 0 && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => onRedeploy(e.to.short)} title="Deploy this version again (roll back)">Redeploy</Button>}
          </div>
        );
      })}
      {open && <LogModal entry={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

// Deploy pipeline for any app: preview what's coming, smart steps, live run,
// and history. getUrl/putUrl: saved steps; record: { kind, key } for history.
export default function DeployPanel({ server, name, getUrl, putUrl, putExtra = {}, record, onDeployed }) {
  const [config, setConfig] = useState(null);
  const [steps, setSteps] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [view, setView] = useState('deploy'); // deploy | history
  const [phase, setPhase] = useState('plan'); // plan | run
  const [refType, setRefType] = useState('latest');
  const [branch, setBranch] = useState('');
  const [commit, setCommit] = useState('');
  const [plan, setPlan] = useState(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const [runSteps, setRunSteps] = useState([]);
  const [historyKey, setHistoryKey] = useState(0);
  const output = useRef(null);
  const task = useTask(server.id, output);

  useEffect(() => {
    setConfig(null);
    setPlan(null);
    api.get(getUrl).then((c) => {
      setConfig(c);
      setSteps(c.steps);
      setDirty(!c.saved);
    }).catch((e) => setError(e.message));
  }, [getUrl]);

  const currentRef = () => (refType === 'branch'
    ? { type: 'branch', value: branch }
    : refType === 'commit' ? { type: 'commit', value: commit.trim() } : { type: 'latest', branch: plan?.git?.branch || plan?.target?.branch || undefined });

  const loadPlan = useCallback(async (r, s) => {
    if (!config) return;
    const ref = r || currentRef();
    if ((ref.type === 'commit' || ref.type === 'branch') && !ref.value) return;
    setPlanning(true);
    setPlanError('');
    try {
      setPlan(await api.post(`/api/servers/${server.id}/deploy/plan`, { cwd: config.cwd, runAs: config.runAs, steps: s || steps, ref, ...record }));
    } catch (e) {
      setPlanError(e.message);
    } finally {
      setPlanning(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, server.id, refType, branch, commit, steps, plan]);

  useEffect(() => {
    if (config && !plan && !planning) loadPlan({ type: 'latest' }, config.steps);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  const update = (i, patch) => { setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x))); setDirty(true); };
  const move = (i, d) => { setSteps((s) => { const n = [...s]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; }); setDirty(true); };

  async function save() {
    try {
      const c = await api.put(putUrl, { ...putExtra, cwd: config.cwd, runAs: config.runAs, steps });
      setConfig((old) => ({ ...old, ...c }));
      setDirty(false);
      return true;
    } catch (e) {
      toast.error(e.message);
      return false;
    }
  }

  async function deploy() {
    if (dirty && !(await save())) return;
    const ref = currentRef();
    // Re-plan right before running so the target and skips are current.
    let p;
    try {
      p = await api.post(`/api/servers/${server.id}/deploy/plan`, { cwd: config.cwd, runAs: config.runAs, steps, ref, ...record });
      setPlan(p);
    } catch (e) {
      return toast.error(e.message);
    }
    const toRun = p.steps.filter((s) => s.enabled && !s.skip);
    setRunSteps(toRun);
    setPhase('run');
    const r = await task.run(p.cwd || config.cwd, toRun, {
      record,
      runAs: config.runAs || undefined,
      meta: {
        ref,
        from: p.git?.head ? { short: p.git.head.short, subject: p.git.head.subject } : null,
        incoming: p.incoming?.length ?? null,
        skipped: p.steps.filter((s) => s.enabled && s.skip).map((s) => s.label),
      },
    });
    desktopNotice(record, r.ok ? `${name} deployed` : r.cancelled ? `${name}: deploy cancelled` : `${name}: deploy failed`, p.target ? `${p.target.short} ${p.target.subject}` : '');
    if (r.ok) toast.success(`${name} deployed`);
    else if (r.cancelled) toast.info('Deploy cancelled');
    else toast.error(`Deploy failed${r.failedStep != null ? ` at “${toRun[r.failedStep]?.label}”` : ''}`);
    setHistoryKey((k) => k + 1);
    api.get(getUrl).then((c) => setConfig((old) => ({ ...old, ...c }))).catch(() => {});
    onDeployed?.();
  }

  function redeploy(short) {
    setView('deploy');
    setPhase('plan');
    setRefType('commit');
    setCommit(short);
    loadPlan({ type: 'commit', value: short });
  }

  if (error) return <div className="p-4"><ErrorNote>{error}</ErrorNote></div>;
  if (!config) return <div className="p-4"><Loader2 className="size-4 animate-spin text-muted" /></div>;

  const git = plan?.git;
  const incoming = plan?.incoming || [];
  const outgoing = plan?.outgoing || [];
  const skipped = (plan?.steps || []).filter((s) => s.enabled && s.skip);
  const deployLabel = !plan?.target ? 'Deploy' : plan.upToDate ? 'Redeploy' : outgoing.length && !incoming.length ? `Roll back ${outgoing.length} commit${outgoing.length > 1 ? 's' : ''}` : incoming.length ? `Deploy ${incoming.length} commit${incoming.length > 1 ? 's' : ''}` : 'Deploy';
  const last = config.lastDeploy;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <Segmented value={view} onChange={(v) => { setView(v); if (v === 'deploy' && phase === 'plan') loadPlan(); }} options={[['deploy', 'Deploy', Rocket], ['history', 'History', History], ['releases', 'Releases', Layers], ['auto', 'Automation', Bot]]} />
        <span className="flex-1" />
        {last && <span className={`truncate text-[11.5px] whitespace-nowrap ${last.ok ? 'text-muted' : 'text-bad'}`} title={`Last deploy ${last.ok ? 'succeeded' : last.cancelled ? 'cancelled' : 'failed'}`}>{last.ok ? '✓' : last.cancelled ? '■' : '✕'} {ago(last.at)}</span>}
      </div>

      {view === 'history' && <div className="min-h-0 flex-1 overflow-y-auto"><HistoryView key={historyKey} server={server} record={record} onRedeploy={redeploy} /></div>}
      {view === 'auto' && <div className="min-h-0 flex-1 overflow-y-auto"><AutomationView server={server} record={record} branches={plan?.git?.branches || []} defaultBranch={plan?.target?.branch || plan?.git?.branch || plan?.git?.defaultBranch} onChanged={() => setHistoryKey((k) => k + 1)} /></div>}
      {view === 'releases' && <div className="min-h-0 flex-1 overflow-y-auto"><ReleasesView server={server} record={record} cwd={config.cwd} runAs={config.runAs} onChanged={() => { setPlan(null); setHistoryKey((k) => k + 1); onDeployed?.(); }} /></div>}

      {/* Live run — the output terminal stays mounted so nothing is lost */}
      <div className="flex min-h-0 flex-1 flex-col gap-3" style={{ display: view === 'deploy' && phase === 'run' ? 'flex' : 'none' }}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <StepList steps={runSteps} statuses={task.statuses} />
            {skipped.length > 0 && <div className="mt-1.5 space-y-1">{skipped.map((s) => <div key={s.label} className="flex items-center gap-2 text-[12px] text-faint"><CircleSlash className="size-3.5" /> {s.label} — skipped ({s.reason.toLowerCase()})</div>)}</div>}
          </div>
          {task.running
            ? <Button variant="danger" icon={Square} onClick={task.cancel}>Cancel</Button>
            : <Button icon={Undo2} onClick={() => { setPhase('plan'); setRefType('latest'); loadPlan({ type: 'latest' }); }}>Done</Button>}
        </div>
        <TaskOutput ref={output} className="min-h-[260px] flex-1" />
      </div>

      {view === 'deploy' && phase === 'plan' && (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {git?.isRepo === false ? (
            <div className="rounded-lg border border-line bg-panel-2/40 px-3 py-2.5 text-[12.5px] text-muted">This folder isn’t a Git repository, so there’s nothing to preview — deploys just run the steps below.</div>
          ) : (
            <div className="rounded-lg border border-line">
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5 text-[12.5px]">
                <GitBranch className="size-3.5 text-muted" />
                {git ? (
                  <>
                    <span className="text-muted">Live</span>
                    {plan?.mode === 'releases' ? <Badge tone="ok" icon={Zap}>zero-downtime</Badge> : git.detached ? <Badge tone="warn">pinned commit</Badge> : <Badge mono>{git.branch}</Badge>}
                    <code className="!bg-transparent !p-0 text-muted">{git.head.short}</code>
                    <span className="min-w-0 flex-1 truncate">{git.head.subject}</span>
                    <span className="text-faint">{git.head.ago}</span>
                  </>
                ) : <span className="flex-1 text-muted">{planning ? 'Checking the repository…' : 'Repository status unknown'}</span>}
                <Button size="xs" variant="ghost" icon={RefreshCw} loading={planning} onClick={() => loadPlan()}>Check for updates</Button>
              </div>
              <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                <span className="text-[12px] text-muted">Deploy</span>
                <Segmented value={refType} onChange={(t) => {
                  setRefType(t);
                  if (t === 'latest') loadPlan({ type: 'latest', branch: git?.branch || undefined });
                  if (t === 'branch') {
                    const b = branch || git?.branch || git?.branches?.[0] || '';
                    setBranch(b);
                    if (b) loadPlan({ type: 'branch', value: b });
                  }
                }} options={[['latest', 'Latest'], ['branch', 'Branch'], ['commit', 'Commit / tag']]} />
                {refType === 'branch' && (
                  <select className="input !h-7 !w-auto !py-0 font-mono text-[12px]" value={branch} onChange={(e) => { setBranch(e.target.value); loadPlan({ type: 'branch', value: e.target.value }); }}>
                    {(git?.branches || []).map((b) => <option key={b} value={b}>{b}</option>)}
                  </select>
                )}
                {refType === 'commit' && (
                  <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); loadPlan({ type: 'commit', value: commit.trim() }); }}>
                    <input className="input !h-7 !w-40 font-mono text-[12px]" placeholder="a1b2c3d or v1.2.0" value={commit} onChange={(e) => setCommit(e.target.value)} list={`tags-${record.key}`} />
                    <datalist id={`tags-${record.key}`}>{(git?.tags || []).map((t) => <option key={t} value={t} />)}</datalist>
                    <Button size="xs" type="submit" disabled={!commit.trim()}>Preview</Button>
                  </form>
                )}
              </div>
            </div>
          )}

          <ErrorNote>{planError}</ErrorNote>
          {plan?.fetchError && <div className="flex gap-2 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-[12.5px] text-warn"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> Couldn’t fetch from the remote, so this preview may be out of date: {plan.fetchError}</div>}
          {git?.dirty > 0 && <div className="flex gap-2 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-[12.5px] text-warn"><FileWarning className="mt-0.5 size-3.5 shrink-0" /> {git.dirty} file{git.dirty > 1 ? 's were' : ' was'} changed directly on the server. Pulling may fail — commit them to Git or undo them first.</div>}

          {plan?.target && (
            <div className="space-y-3">
              {plan.upToDate ? (
                <div className="flex items-center gap-2 text-[13px] text-ok"><CheckCircle2 className="size-4" /> Already up to date with {plan.target.type === 'commit' ? plan.target.short : `origin/${plan.target.branch}`}.</div>
              ) : (
                <>
                  {incoming.length > 0 && (
                    <div>
                      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-muted"><ArrowDown className="size-3.5 text-ok" /> {incoming.length} new commit{incoming.length > 1 ? 's' : ''}</div>
                      <div className="rounded-lg border border-line px-3 py-1">{incoming.map((c) => <CommitRow key={c.short} c={c} />)}</div>
                    </div>
                  )}
                  {outgoing.length > 0 && (
                    <div>
                      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-bad"><ArrowUp className="size-3.5" /> {outgoing.length} commit{outgoing.length > 1 ? 's' : ''} will be undone</div>
                      <div className="rounded-lg border border-bad/25 px-3 py-1">{outgoing.map((c) => <CommitRow key={c.short} c={c} tone="bad" />)}</div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {plan.flags.jsDeps && <Badge tone="accent" icon={Package}>JS dependencies change</Badge>}
                    {plan.flags.phpDeps && <Badge tone="accent" icon={Package}>PHP dependencies change</Badge>}
                    {plan.flags.migrations.length > 0 && <Badge tone="warn" icon={Database}>{plan.flags.migrations.length} new migration{plan.flags.migrations.length > 1 ? 's' : ''}</Badge>}
                    {plan.flags.envExample && <Badge tone="warn" icon={AlertTriangle}>.env.example changed — check for new settings</Badge>}
                    {plan.files.length > 0 && (
                      <button onClick={() => setShowFiles((v) => !v)} className="flex items-center gap-1 text-[11.5px] text-muted hover:text-fg">
                        {showFiles ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />} {plan.files.length} file{plan.files.length > 1 ? 's' : ''} changed
                      </button>
                    )}
                  </div>
                  {showFiles && (
                    <div className="max-h-48 overflow-y-auto rounded-lg border border-line px-3 py-1.5 font-mono text-[11.5px]">
                      {plan.files.map((f) => (
                        <div key={f.file} className="flex gap-2 py-0.5">
                          <span className={{ A: 'text-ok', D: 'text-bad', M: 'text-warn' }[f.status] || 'text-muted'}>{f.status}</span>
                          <span className="truncate">{f.file}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[12px] font-medium text-muted">Steps</span>
              <Button size="xs" variant="ghost" icon={Pencil} onClick={() => { if (editing && !dirty) loadPlan(); setEditing((e) => !e); }}>{editing ? 'Done editing' : 'Edit steps'}</Button>
            </div>
            {!editing ? (
              <ol className="space-y-0.5">
                {(plan?.steps || steps).filter((s) => s.enabled).map((s, i) => (
                  <li key={i} className={`flex items-center gap-2.5 rounded-md px-1 py-1.5 text-[12.5px] ${s.skip ? 'text-faint' : ''}`}>
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-line text-[10.5px] text-muted">{i + 1}</span>
                    <span className={`min-w-0 flex-1 truncate ${s.skip ? 'line-through' : ''}`} title={s.command}>{s.label}</span>
                    {s.skip ? <Badge>skip · {s.reason.replace(/^No /, 'no ')}</Badge> : plan && isInstall(s) ? <Badge tone="accent">runs · dependencies changed</Badge> : null}
                  </li>
                ))}
              </ol>
            ) : (
              <div className="space-y-2">
                <p className="text-[12px] text-muted">Each step runs in the app folder{config.runAs ? ` as ${config.runAs}` : ''}. If one fails, the rest are skipped and the running app is left as it was.</p>
                {steps.map((s, i) => (
                  <div key={i} className="flex items-start gap-2 rounded-lg border border-line bg-panel-2/40 p-2">
                    <input type="checkbox" className="mt-2 size-4 accent-[var(--accent)]" checked={s.enabled} onChange={(e) => update(i, { enabled: e.target.checked })} title="Run this step" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <input className="input !h-7 text-[12px] font-medium" value={s.label} onChange={(e) => update(i, { label: e.target.value })} />
                      <input className="input !h-7 font-mono text-[12px]" value={s.command} onChange={(e) => update(i, { command: e.target.value })} spellCheck={false} />
                      {(INSTALL_RE.test(s.command.trim()) || s.when) && (
                        <select className="input !h-7 !w-auto text-[12px]" value={s.when || 'deps'} onChange={(e) => update(i, { when: e.target.value })}>
                          <option value="deps">Smart — only when dependencies change</option>
                          <option value="always">Always run</option>
                        </select>
                      )}
                    </div>
                    <div className="flex flex-col">
                      <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" /></button>
                      <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" /></button>
                      <button className="rounded p-0.5 text-muted hover:text-bad" onClick={() => { setSteps((x) => x.filter((_, j) => j !== i)); setDirty(true); }}><Trash2 className="size-3.5" /></button>
                    </div>
                  </div>
                ))}
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" icon={Plus} onClick={() => { setSteps((s) => [...s, { label: 'New step', command: '', enabled: true }]); setDirty(true); }}>Add step</Button>
                  <span className="flex-1" />
                  {dirty && <Button size="sm" onClick={async () => { if (await save()) { toast.success('Steps saved'); loadPlan(); } }}>Save steps</Button>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {view === 'deploy' && phase === 'plan' && (
        <div className="flex items-center gap-2 border-t border-line pt-3">
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
            {plan?.mode === 'releases' && <span className="mr-1.5 text-ok">New release, instant switch{plan.releases?.health || record.kind === 'node' ? ', health-checked' : ''} ·</span>}
            {plan?.target ? <>Target <code className="!bg-transparent !p-0">{plan.target.short}</code> · {plan.target.subject}</> : config.cwd}
          </span>
          <Button variant="primary" icon={outgoing.length && !incoming.length ? RotateCcw : Rocket} disabled={planning || !steps.some((s) => s.enabled) || (refType !== 'latest' && !plan?.target)} onClick={deploy}>
            {deployLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
