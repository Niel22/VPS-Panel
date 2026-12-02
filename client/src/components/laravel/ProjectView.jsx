import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertOctagon, AlertTriangle, CheckCircle2, Clock, FileCog, FolderOpen, Gauge, GitBranch, Info, LayoutDashboard,
  ListChecks, Loader2, Play, Plus, RefreshCw, RotateCw, Rocket, ScrollText, ShieldAlert, Square, SquareTerminal, Trash2,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button, Card, ErrorNote, Modal } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';
import LogViewer from '../system/LogViewer.jsx';
import DeployPanel from '../node/DeployPanel.jsx';
import { TaskOutput, useTask } from '../node/useTask.jsx';
import ArtisanTab from './ArtisanTab.jsx';

// ---------- health checks ----------
function buildChecks(p, migrations, actions) {
  const list = [];
  const env = p.env || {};
  const prod = (env.APP_ENV || '').toLowerCase() === 'production';
  if (!p.hasEnv) list.push(['danger', '.env file is missing — the app can’t start without it.', 'Create from .env.example', () => actions.task('cp -n .env.example .env', 'Create .env')]);
  if (p.hasEnv && !p.appKeySet) list.push(['danger', 'APP_KEY is not set — sessions and encryption won’t work.', 'Generate key', () => actions.task('php artisan key:generate --force --ansi', 'Generate APP_KEY')]);
  if (prod && /^(true|1)$/i.test(env.APP_DEBUG || '')) list.push(['danger', 'APP_DEBUG is on in production — visitors can see error pages with code and secrets.', 'Edit .env', actions.editEnv]);
  if (!p.vendor) list.push(['danger', 'Composer packages are not installed (no vendor folder).', 'composer install', () => actions.task('composer install --no-dev --optimize-autoloader --no-interaction --ansi', 'composer install')]);
  const notWritable = (p.writable || []).filter((w) => !w.ok);
  if (notWritable.length) list.push(['warn', `The web server (${p.webUser}) can’t write to ${notWritable.map((w) => w.path).join(', ')} — this causes 500 errors.`, 'Fix permissions', actions.fixPerms]);
  if (migrations?.pending?.length) list.push(['warn', `${migrations.pending.length} migration${migrations.pending.length > 1 ? 's' : ''} not run yet: ${migrations.pending.slice(0, 3).join(', ')}${migrations.pending.length > 3 ? '…' : ''}`, 'Run migrations', () => actions.task('php artisan migrate --force --ansi', 'Run migrations')]);
  if (p.down) list.push(['warn', 'The site is in maintenance mode — visitors see a 503 page.', 'Bring it back up', () => actions.task('php artisan up --ansi', 'Maintenance mode off')]);
  const queue = (env.QUEUE_CONNECTION || 'sync').toLowerCase();
  if (!['sync', 'null'].includes(queue) && !p.workers.length) list.push(['warn', `Queue is "${queue}" but no worker is running for this project — queued jobs (emails, etc.) will never be processed.`, 'Add a worker', actions.goQueue]);
  if (p.scheduler === false) list.push(['info', 'The scheduler isn’t set up — scheduled tasks (schedule:run) won’t run.', 'Enable scheduler', actions.enableScheduler]);
  if (prod && !p.configCached) list.push(['info', 'Config isn’t cached — caching makes production faster.', 'Optimize', () => actions.task('php artisan optimize --ansi', 'Optimize')]);
  if (!p.storageLinked) list.push(['info', 'public/storage link is missing — uploaded files may not be reachable from the web.', 'storage:link', () => actions.task('php artisan storage:link --ansi', 'storage:link')]);
  const big = p.logs.find((l) => l.size > 200 * 1024 * 1024);
  if (big) list.push(['info', `${big.path.split('/').pop()} is ${bytes(big.size)}.`, 'Empty it', () => actions.task(`: > ${JSON.stringify(big.path)}`, 'Empty log file')]);
  return list;
}

const LEVEL = {
  danger: [AlertOctagon, 'text-bad', 'border-bad/30 bg-bad/5'],
  warn: [AlertTriangle, 'text-warn', 'border-warn/30 bg-warn/5'],
  info: [Info, 'text-accent', 'border-line bg-panel-2/40'],
};

function OverviewTab({ server, p, migrations, actions, runState }) {
  const checks = buildChecks(p, migrations, actions);
  const env = p.env || {};
  const settings = ['APP_ENV', 'APP_DEBUG', 'APP_URL', 'DB_CONNECTION', 'QUEUE_CONNECTION', 'CACHE_STORE', 'CACHE_DRIVER', 'SESSION_DRIVER', 'MAIL_MAILER', 'LOG_CHANNEL'].filter((k) => env[k] != null);
  return (
    <div className="grid gap-4 p-5 xl:grid-cols-[1fr_340px]">
      <div className="space-y-4">
        <Card title="Health check" icon={ListChecks} action={migrations === null ? <span className="flex items-center gap-1 text-xs text-muted"><Loader2 className="size-3 animate-spin" />checking migrations</span> : null}>
          {checks.length === 0 ? (
            <div className="flex items-center gap-2 py-2 text-sm text-ok"><CheckCircle2 className="size-4" /> Everything looks good.</div>
          ) : (
            <div className="space-y-2">
              {checks.map(([level, text, fix, onFix], i) => {
                const [Icon, color, box] = LEVEL[level];
                return (
                  <div key={i} className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 text-sm ${box}`}>
                    <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} />
                    <span className="flex-1">{text}</span>
                    {fix && <Button size="sm" disabled={runState.running} onClick={onFix}>{fix}</Button>}
                  </div>
                );
              })}
            </div>
          )}
          {migrations && !migrations.ok && <p className="mt-2 text-xs text-muted">Couldn’t check migrations: {migrations.error}</p>}
        </Card>
        <div style={{ display: runState.visible ? 'block' : 'none' }}>
          <Card title={runState.label || 'Output'} icon={SquareTerminal} action={runState.running ? <Button size="sm" variant="danger" icon={Square} onClick={runState.cancel}>Stop</Button> : null}>
            <TaskOutput ref={runState.outputRef} className="h-64" />
          </Card>
        </div>
      </div>

      <div className="space-y-4">
        <Card title="Versions" icon={Gauge}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted">Laravel</dt><dd>{p.laravel || '—'}</dd>
            <dt className="text-muted">PHP</dt><dd>{p.php || 'not found'}</dd>
            <dt className="text-muted">Composer</dt><dd>{p.composer || 'not installed'}</dd>
            <dt className="text-muted">Owner</dt><dd>{p.owner}</dd>
            <dt className="text-muted">Web server user</dt><dd>{p.webUser}</dd>
            {p.git && <><dt className="text-muted">Git</dt><dd className="truncate" title={p.git.lastCommit}><GitBranch className="mr-1 inline size-3" />{p.git.branch}</dd></>}
            {migrations?.ok && <><dt className="text-muted">Migrations</dt><dd>{migrations.ran} run, {migrations.pending.length} pending</dd></>}
          </dl>
        </Card>
        <Card title="Settings (.env)" icon={FileCog} action={<Button size="sm" variant="ghost" onClick={actions.editEnv}>Edit</Button>}>
          {settings.length ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {settings.map((k) => (
                <div key={k} className="contents">
                  <dt className="font-mono text-xs leading-5 text-muted">{k}</dt>
                  <dd className={`truncate font-mono text-xs leading-5 ${k === 'APP_DEBUG' && /true|1/i.test(env[k]) && /production/i.test(env.APP_ENV || '') ? 'text-bad' : ''}`}>{env[k] || '""'}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="text-sm text-muted">No .env settings found.</p>}
          <p className="mt-2 text-[11px] text-muted">Passwords and keys are never read by this app.</p>
        </Card>
      </div>
    </div>
  );
}

// ---------- queue workers, scheduler, PHP-FPM ----------
function WorkerModal({ server, p, onClose, onCreated }) {
  const [form, setForm] = useState({
    name: `${p.path.split('/').pop().replace(/[^\w-]/g, '-')}-worker`,
    mode: p.horizon ? 'horizon' : 'queue',
    processes: 2,
    tries: 3,
    timeout: 3600,
    queue: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  async function create(overwrite = false) {
    setBusy(true);
    setError('');
    try {
      await api.post(`/api/servers/${server.id}/laravel/worker`, { ...form, path: p.path, owner: p.owner, overwrite });
      onCreated();
    } catch (e) {
      if (e.code === 'EXISTS' && window.confirm(`${e.message}. Replace it?`)) return create(true);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Add a queue worker" onClose={onClose} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => create()}>Create & start</Button></>}>
      <div className="space-y-3">
        <p className="text-sm text-muted">Creates a Supervisor program that keeps <code>{form.mode === 'horizon' ? 'artisan horizon' : 'artisan queue:work'}</code> running as <b className="text-fg">{p.owner}</b>, restarts it if it crashes, and starts it on boot.</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label">Name</label><input className="input font-mono" value={form.name} onChange={set('name')} /></div>
          <div>
            <label className="label">Type</label>
            <select className="input" value={form.mode} onChange={set('mode')}>
              <option value="queue">queue:work</option>
              {p.horizon && <option value="horizon">Horizon</option>}
            </select>
          </div>
        </div>
        {form.mode === 'queue' && (
          <div className="grid grid-cols-4 gap-3">
            <div><label className="label">Processes</label><input className="input" type="number" min="1" max="32" value={form.processes} onChange={set('processes')} /></div>
            <div><label className="label">Tries</label><input className="input" type="number" min="1" max="20" value={form.tries} onChange={set('tries')} /></div>
            <div><label className="label">Max time (s)</label><input className="input" type="number" value={form.timeout} onChange={set('timeout')} /></div>
            <div><label className="label">Queues</label><input className="input font-mono" placeholder="default" value={form.queue} onChange={set('queue')} /></div>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

function QueueTab({ server, p, reload, actions }) {
  const [workers, setWorkers] = useState(null);
  const [busy, setBusy] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const base = `/api/servers/${server.id}`;
  const programs = p.workers.map((w) => w.program).join(',');

  const load = useCallback(() => {
    if (!programs) return setWorkers([]);
    api.get(`${base}/laravel/workers?programs=${encodeURIComponent(programs)}`).then((r) => setWorkers(r.workers)).catch(() => setWorkers([]));
  }, [base, programs]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  async function call(key, fn, ok) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      load();
      reload();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="space-y-4 p-5">
      <Card title="Queue workers" icon={ListChecks} action={p.supervisor && p.canRoot ? <Button size="sm" icon={Plus} onClick={() => setShowNew(true)}>Add worker</Button> : null}>
        {!p.canRoot ? (
          <p className="text-sm text-warn">Managing workers needs root. Add your sudo password in the server settings.</p>
        ) : !p.supervisor ? (
          <div className="flex items-center gap-3 text-sm">
            <span className="flex-1 text-muted">Supervisor keeps queue workers running. It isn’t installed on this server.</span>
            <Button variant="primary" loading={busy === 'install'} onClick={() => call('install', () => api.post(`${base}/laravel/install-supervisor`), 'Supervisor installed')}>Install Supervisor</Button>
          </div>
        ) : p.workers.length === 0 ? (
          <p className="text-sm text-muted">No workers for this project. Queue: <code>{p.env.QUEUE_CONNECTION || 'sync'}</code>{(p.env.QUEUE_CONNECTION || 'sync') === 'sync' ? ' — jobs run immediately, no worker needed.' : '.'}</p>
        ) : (
          <div className="space-y-3">
            {p.workers.map((w) => {
              const procs = (workers || []).filter((x) => x.name === w.program || x.name.startsWith(`${w.program}:`));
              return (
                <div key={w.program} className="rounded-lg border border-line p-3">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{w.program}</span>
                    <span className="truncate font-mono text-xs text-muted">{w.file}</span>
                    <span className="flex-1" />
                    <Button size="sm" variant="ghost" icon={RotateCw} loading={busy === `${w.program}restart`} onClick={() => call(`${w.program}restart`, () => api.post(`${base}/laravel/worker/${w.program}/restart`), `${w.program} restarted`)}>Restart</Button>
                    <Button size="sm" variant="ghost" icon={Square} loading={busy === `${w.program}stop`} onClick={() => call(`${w.program}stop`, () => api.post(`${base}/laravel/worker/${w.program}/stop`), `${w.program} stopped`)}>Stop</Button>
                    <Button size="sm" variant="ghost" icon={Play} loading={busy === `${w.program}start`} onClick={() => call(`${w.program}start`, () => api.post(`${base}/laravel/worker/${w.program}/start`), `${w.program} started`)}>Start</Button>
                    <Button size="icon" variant="ghost" icon={Trash2} onClick={() => setConfirm(w)} title="Remove worker" />
                  </div>
                  <div className="mt-2 space-y-1">
                    {workers === null ? <Loader2 className="size-3.5 animate-spin text-muted" /> : procs.length === 0 ? <div className="text-xs text-muted">Not loaded by Supervisor yet.</div> : procs.map((x) => (
                      <div key={x.name} className="flex items-center gap-2 font-mono text-xs">
                        <span className={`size-2 rounded-full ${x.state === 'RUNNING' ? 'bg-ok' : x.state === 'STARTING' ? 'bg-warn' : x.state === 'STOPPED' ? 'bg-muted/40' : 'bg-bad'}`} />
                        <span>{x.name}</span><span className={x.state === 'RUNNING' ? 'text-ok' : 'text-warn'}>{x.state}</span><span className="text-muted">{x.info}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="Scheduler" icon={Clock}>
        <div className="flex items-center gap-3 text-sm">
          <span className="flex-1">
            {p.scheduler === null ? <span className="text-muted">Can’t read {p.owner}’s cron jobs without root.</span>
              : p.scheduler ? <span className="text-ok">On — <code>schedule:run</code> runs every minute as {p.owner}.</span>
                : <span className="text-muted">Off — tasks in your schedule won’t run.</span>}
          </span>
          {p.scheduler !== null && (
            <Button loading={busy === 'sched'} variant={p.scheduler ? 'secondary' : 'primary'}
              onClick={() => call('sched', () => api.post(`${base}/laravel/scheduler`, { path: p.path, owner: p.owner, enabled: !p.scheduler }), p.scheduler ? 'Scheduler turned off' : 'Scheduler turned on')}>
              {p.scheduler ? 'Turn off' : 'Turn on'}
            </Button>
          )}
        </div>
      </Card>

      <Card title="PHP-FPM" icon={Gauge}>
        {p.fpm.length === 0 ? <p className="text-sm text-muted">No PHP-FPM service found.</p> : p.fpm.map((f) => (
          <div key={f.name} className="flex items-center gap-2 py-1 text-sm">
            <span className={`size-2 rounded-full ${f.active === 'active' ? 'bg-ok' : 'bg-bad'}`} />
            <span className="font-medium">{f.name.replace(/\.service$/, '')}</span>
            <span className="text-xs text-muted">{f.active} ({f.sub})</span>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" loading={busy === `fpm-reload-${f.name}`} disabled={!p.canRoot} onClick={() => call(`fpm-reload-${f.name}`, () => api.post(`${base}/services/${encodeURIComponent(f.name)}/reload`), `${f.name} reloaded`)} title="Reload — picks up code/opcache changes without dropping requests">Reload</Button>
            <Button size="sm" variant="ghost" loading={busy === `fpm-restart-${f.name}`} disabled={!p.canRoot} onClick={() => call(`fpm-restart-${f.name}`, () => api.post(`${base}/services/${encodeURIComponent(f.name)}/restart`), `${f.name} restarted`)}>Restart</Button>
          </div>
        ))}
      </Card>

      {showNew && <WorkerModal server={server} p={p} onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); toast.success('Worker created and started'); reload(); }} />}
      {confirm && (
        <ConfirmModal title={`Remove ${confirm.program}?`} danger confirmText="Remove" onClose={() => setConfirm(null)}
          onConfirm={async () => { await api.post(`${base}/laravel/worker/${confirm.program}/remove`, { file: confirm.file }); toast.success('Worker removed'); reload(); }}>
          <p>The worker stops and its Supervisor config <code>{confirm.file}</code> is deleted.</p>
        </ConfirmModal>
      )}
    </div>
  );
}

function LogsTab({ server, p, actions }) {
  const [file, setFile] = useState(p.logs[0]?.path || `${p.path}/storage/logs/laravel.log`);
  return (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center gap-2">
        <select className="input !w-auto !py-1.5 font-mono text-xs" value={file} onChange={(e) => setFile(e.target.value)}>
          {(p.logs.length ? p.logs : [{ path: file, size: 0 }]).map((l) => <option key={l.path} value={l.path}>{l.path.split('/').pop()} ({bytes(l.size)})</option>)}
        </select>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" icon={Trash2} onClick={() => actions.task(`: > ${JSON.stringify(file)}`, `Empty ${file.split('/').pop()}`)}>Empty this log</Button>
      </div>
      <div className="min-h-0 flex-1">
        <LogViewer key={file} serverId={server.id} source={{ type: 'file', path: file }} title={file}
          downloadUrl={`/api/servers/${server.id}/logs/download?path=${encodeURIComponent(file)}`} />
      </div>
    </div>
  );
}

// ---------- main ----------
export default function ProjectView({ server, project, onOpenFiles, onRemove }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  const [migrations, setMigrations] = useState(null);
  const [tab, setTab] = useState('overview');
  const [confirm, setConfirm] = useState(null);
  const [run, setRun] = useState({ visible: false, label: '' });
  const outputRef = useRef(null);
  const task = useTask(server.id, outputRef);
  const base = `/api/servers/${server.id}/laravel`;

  const load = useCallback(async () => {
    try {
      const d = await api.get(`${base}/project?path=${encodeURIComponent(project.path)}`);
      setP(d);
      setError('');
      api.get(`${base}/migrations?path=${encodeURIComponent(project.path)}&owner=${encodeURIComponent(d.owner)}`).then(setMigrations).catch(() => setMigrations({ ok: false, error: 'failed' }));
    } catch (e) {
      setError(e.message);
    }
  }, [base, project.path]);

  useEffect(() => {
    setP(null);
    setMigrations(null);
    setTab('overview');
    load();
  }, [load]);

  if (error) return <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted"><p>{error}</p><Button icon={RefreshCw} onClick={load}>Try again</Button></div>;
  if (!p) return <div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted" /></div>;

  // Run as the project owner when possible, so new files get the right owner.
  const canRunAsOwner = p.owner === p.me || p.canRoot;
  const runAs = canRunAsOwner ? p.owner : undefined;

  const actions = {
    task: async (command, label) => {
      setTab('overview');
      setRun({ visible: true, label });
      const r = await task.run(p.path, [{ label, command }], { runAs });
      if (r.ok) toast.success(`${label}: done`);
      else if (!r.cancelled) toast.error(`${label} failed — see the output`);
      load();
    },
    editEnv: () => onOpenFiles(p.path, `${p.path}/.env`),
    goQueue: () => setTab('queue'),
    enableScheduler: async () => {
      try {
        await api.post(`${base}/scheduler`, { path: p.path, owner: p.owner, enabled: true });
        toast.success('Scheduler turned on');
        load();
      } catch (e) {
        toast.error(e.message);
      }
    },
    fixPerms: () => setConfirm('perms'),
  };

  const tabs = [
    ['overview', 'Overview', LayoutDashboard],
    ['artisan', 'Artisan & Composer', SquareTerminal],
    ['queue', 'Queue & scheduler', ListChecks],
    ['logs', 'Logs', ScrollText],
    ['deploy', 'Deploy', Rocket],
  ];
  const envName = p.env.APP_ENV || 'unknown';

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-base font-semibold">{p.name}</span>
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${envName === 'production' ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}`}>{envName}</span>
            {p.down && <span className="rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-semibold text-warn uppercase">maintenance</span>}
            {p.laravel && <span className="text-xs text-muted">Laravel {p.laravel} · PHP {p.php}</span>}
          </div>
          <div className="truncate font-mono text-xs text-muted">{p.path}{p.env.APP_URL ? ` · ${p.env.APP_URL}` : ''}</div>
        </div>
        <Button size="sm" variant="ghost" icon={FolderOpen} onClick={() => onOpenFiles(p.path)}>Files</Button>
        <Button size="sm" variant="ghost" icon={FileCog} onClick={actions.editEnv}>.env</Button>
        <Button size="icon" variant="ghost" icon={RefreshCw} onClick={load} title="Refresh" />
        <Button size="icon" variant="ghost" icon={Trash2} onClick={() => setConfirm('remove')} title="Remove from this list" />
      </div>
      {!canRunAsOwner && (
        <div className="flex items-start gap-2 border-b border-warn/30 bg-warn/10 px-5 py-2 text-xs text-warn">
          <ShieldAlert className="size-4 shrink-0" />
          Commands will run as {p.me}, but the project belongs to {p.owner}. Files they create (cache, logs) may not be writable by the site. Add your sudo password in the server settings so commands can run as {p.owner}.
        </div>
      )}
      <nav className="flex gap-1 border-b border-line bg-panel px-3">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} onClick={() => setTab(id)} className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${tab === id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}>
            <Icon className="size-3.5" /> {label}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div style={{ display: tab === 'overview' ? 'block' : 'none' }}>
          <OverviewTab server={server} p={p} migrations={migrations} actions={actions} runState={{ ...run, running: task.running, cancel: task.cancel, outputRef }} />
        </div>
        {tab === 'artisan' && <ArtisanTab server={server} project={p} runAs={runAs} />}
        {tab === 'queue' && <QueueTab server={server} p={p} reload={load} actions={actions} />}
        {tab === 'logs' && <LogsTab server={server} p={p} actions={actions} />}
        {tab === 'deploy' && (
          <DeployPanel
            server={server}
            name={p.name}
            getUrl={`${base}/deploy-config?path=${encodeURIComponent(p.path)}`}
            putUrl={`${base}/deploy-config`}
            putExtra={{ path: p.path }}
            record={{ kind: 'laravel', key: p.path }}
            onDeployed={load}
          />
        )}
      </div>

      {confirm === 'perms' && (
        <ConfirmModal title="Fix storage permissions?" confirmText="Fix permissions" onClose={() => setConfirm(null)}
          onConfirm={async () => {
            await api.post(`${base}/fix-permissions`, { path: p.path, owner: p.owner, group: p.webUser });
            toast.success('Permissions fixed');
            load();
          }}>
          <p>This makes <code>storage</code> and <code>bootstrap/cache</code> owned by <b className="text-fg">{p.owner}</b> with group <b className="text-fg">{p.webUser}</b>, and writable by both. It runs as root:</p>
          <pre className="overflow-x-auto rounded-lg bg-panel-2 px-3 py-2 font-mono text-xs text-fg">{`cd ${p.path}
chown -R ${p.owner}:${p.webUser} storage bootstrap/cache
find storage bootstrap/cache -type d -exec chmod 2775 {} +
find storage bootstrap/cache -type f -exec chmod 664 {} +`}</pre>
          {!p.canRoot && <p className="text-warn">You need root for this. Add your sudo password in the server settings.</p>}
        </ConfirmModal>
      )}
      {confirm === 'remove' && (
        <ConfirmModal title={`Remove ${p.name} from the list?`} confirmText="Remove" onClose={() => setConfirm(null)} onConfirm={async () => onRemove(p.path)}>
          <p>The project is only removed from this app’s list (and its saved deploy steps). Nothing on the server is changed.</p>
        </ConfirmModal>
      )}
    </div>
  );
}
