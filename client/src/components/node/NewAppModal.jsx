import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FolderSearch, GitBranch, Plus, Trash2 } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Button, ErrorNote, Modal } from '../ui.jsx';
import { StepList, TaskOutput, useTask } from './useTask.jsx';

export default function NewAppModal({ server, home, initialDir, onClose, onCreated }) {
  const base = `/api/servers/${server.id}/node`;
  const [dir, setDir] = useState(initialDir || (home ? `${home}/` : '/var/www/'));
  const [info, setInfo] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null);
  const [phase, setPhase] = useState('form'); // form | running
  const [creating, setCreating] = useState(false);
  const output = useRef(null);
  const task = useTask(server.id, output);

  // Opened from the repo wizard: inspect the cloned folder straight away.
  useEffect(() => {
    if (initialDir) check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function check(e) {
    e?.preventDefault();
    setError('');
    setChecking(true);
    try {
      const i = await api.get(`${base}/inspect?path=${encodeURIComponent(dir.trim())}`);
      setInfo(i);
      const scripts = Object.keys(i.scripts);
      const mode = i.ecosystem ? 'ecosystem' : scripts.includes('start') ? 'npm' : 'file';
      setForm({
        name: (i.name || 'app').replace(/^@[^/]+\//, '').replace(/[^\w.-]/g, '-'),
        mode,
        script: mode === 'ecosystem' ? i.ecosystem : mode === 'npm' ? 'start' : i.main || 'index.js',
        args: '',
        instances: '1',
        maxMemory: '',
        env: [['PORT', ''], ['NODE_ENV', 'production']],
        install: !i.hasNodeModules,
        build: !!i.scripts.build,
      });
    } catch (err) {
      setInfo(null);
      setForm(null);
      setError(err.message);
    } finally {
      setChecking(false);
    }
  }

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const pm = info?.packageManager || 'npm';
  const installCmd = { npm: info?.hasLock ? 'npm ci' : 'npm install', yarn: 'yarn install --frozen-lockfile', pnpm: 'pnpm install --frozen-lockfile', bun: 'bun install' }[pm];
  const preSteps = form ? [
    form.install && { label: 'Install dependencies', command: installCmd, enabled: true },
    form.build && { label: 'Build', command: `${pm === 'npm' ? 'npm run' : `${pm} run`} build`, enabled: true },
  ].filter(Boolean) : [];

  async function create() {
    setError('');
    if (preSteps.length) {
      setPhase('running');
      const r = await task.run(info.dir, preSteps);
      if (!r.ok) {
        setError(r.cancelled ? 'Cancelled.' : 'A step failed — see the output above. Fix it and try again.');
        return;
      }
    }
    setCreating(true);
    try {
      const env = Object.fromEntries(form.env.filter(([k, v]) => k.trim() && v !== ''));
      await api.post(`${base}/apps`, {
        name: form.name.trim(),
        cwd: info.dir,
        mode: form.mode,
        script: form.script,
        args: form.args,
        instances: form.instances === 'max' ? 'max' : Number(form.instances),
        maxMemory: form.maxMemory,
        env,
      });
      onCreated(form.name.trim());
    } catch (err) {
      setError(err.message);
      setPhase('form');
    } finally {
      setCreating(false);
    }
  }

  const scripts = Object.keys(info?.scripts || {});

  return (
    <Modal
      title="Start a new Node.js app"
      width="max-w-2xl"
      onClose={task.running ? () => {} : onClose}
      footer={
        phase === 'running' && task.running ? (
          <Button variant="danger" onClick={task.cancel}>Cancel</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Close</Button>
            {phase === 'running' && <Button onClick={() => setPhase('form')}>Back</Button>}
            <Button variant="primary" icon={Plus} loading={creating} disabled={!form || !form.name.trim()} onClick={create}>
              {preSteps.length && phase === 'form' ? 'Install, build & start' : 'Start app'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4" style={{ display: phase === 'form' ? 'block' : 'none' }}>
        <form onSubmit={check}>
          <label className="label">App folder on the server</label>
          <div className="flex gap-2">
            <input className="input font-mono" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="/home/deploy/my-api" autoFocus />
            <Button type="submit" icon={FolderSearch} loading={checking}>Check</Button>
          </div>
          <p className="mt-1 text-xs text-muted">The folder with your package.json. Upload or <code>git clone</code> your code there first (Files or Terminal tab).</p>
        </form>

        {info && (
          <div className="rounded-lg border border-line bg-panel-2/50 p-3 text-sm">
            <div className="flex items-center gap-2 font-medium">
              <CheckCircle2 className={`size-4 ${info.isNode ? 'text-ok' : 'text-warn'}`} />
              {info.isNode ? info.name : 'No package.json in this folder'}
              {info.engines && <span className="text-xs text-muted">node {info.engines}</span>}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              <span>{pm}{info.hasLock ? ' (lockfile)' : ''}</span>
              <span>{info.hasNodeModules ? 'dependencies installed' : 'dependencies not installed yet'}</span>
              {info.hasEnv && <span>.env found</span>}
              {info.git && <span className="flex items-center gap-1"><GitBranch className="size-3" />{info.git.branch}{info.git.lastCommit ? ` · ${info.git.lastCommit}` : ''}</span>}
            </div>
          </div>
        )}

        {form && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">App name (in PM2)</label>
                <input className="input font-mono" value={form.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              <div>
                <label className="label">How to start it</label>
                <select className="input" value={form.mode} onChange={(e) => {
                  const mode = e.target.value;
                  setForm((f) => ({ ...f, mode, script: mode === 'ecosystem' ? info.ecosystem : mode === 'npm' ? (scripts.includes('start') ? 'start' : scripts[0] || 'start') : info.main || 'index.js' }));
                }}>
                  {scripts.length > 0 && <option value="npm">npm script</option>}
                  <option value="file">Run a file with node</option>
                  {info.ecosystem && <option value="ecosystem">Use {info.ecosystem}</option>}
                </select>
              </div>
            </div>

            {form.mode === 'npm' && (
              <div>
                <label className="label">Script</label>
                <div className="flex flex-wrap gap-1.5">
                  {scripts.map((s) => (
                    <button key={s} type="button" onClick={() => set('script', s)} className={`rounded-md border px-2 py-1 font-mono text-xs ${form.script === s ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-panel-2'}`} title={info.scripts[s]}>
                      {s}
                    </button>
                  ))}
                </div>
                <p className="mt-1 font-mono text-xs text-muted">{info.scripts[form.script]}</p>
              </div>
            )}
            {form.mode === 'file' && (
              <div className="grid grid-cols-[1fr_1fr] gap-3">
                <div>
                  <label className="label">File (relative to the folder)</label>
                  <input className="input font-mono" value={form.script} onChange={(e) => set('script', e.target.value)} placeholder="dist/server.js" />
                </div>
                <div>
                  <label className="label">Arguments (optional)</label>
                  <input className="input font-mono" value={form.args} onChange={(e) => set('args', e.target.value)} />
                </div>
              </div>
            )}

            {form.mode !== 'ecosystem' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="label">Instances</label>
                    <select className="input" value={form.instances} onChange={(e) => set('instances', e.target.value)}>
                      <option value="1">1 (fork mode)</option>
                      <option value="2">2 (cluster)</option>
                      <option value="4">4 (cluster)</option>
                      <option value="max">One per CPU core (cluster)</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">Restart if memory goes above</label>
                    <select className="input" value={form.maxMemory} onChange={(e) => set('maxMemory', e.target.value)}>
                      <option value="">No limit</option>
                      <option value="256M">256 MB</option>
                      <option value="512M">512 MB</option>
                      <option value="1G">1 GB</option>
                      <option value="2G">2 GB</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="label">Environment variables</label>
                  <div className="space-y-1.5">
                    {form.env.map(([k, v], i) => (
                      <div key={i} className="flex gap-1.5">
                        <input className="input !py-1.5 font-mono text-xs" placeholder="NAME" value={k} onChange={(e) => set('env', form.env.map((x, j) => (j === i ? [e.target.value.toUpperCase(), x[1]] : x)))} />
                        <input className="input !py-1.5 font-mono text-xs" placeholder={k === 'PORT' ? 'e.g. 3000' : 'value'} value={v} onChange={(e) => set('env', form.env.map((x, j) => (j === i ? [x[0], e.target.value] : x)))} />
                        <Button size="icon" variant="ghost" icon={Trash2} onClick={() => set('env', form.env.filter((_, j) => j !== i))} />
                      </div>
                    ))}
                    <Button size="sm" variant="ghost" icon={Plus} onClick={() => set('env', [...form.env, ['', '']])}>Add variable</Button>
                  </div>
                  <p className="mt-1 text-xs text-muted">{info.hasEnv ? 'Your app also has a .env file — if it loads it (e.g. dotenv), you don’t need to repeat those here.' : 'Empty values are skipped.'}</p>
                </div>
              </>
            )}

            <div className="space-y-1.5">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form.install} onChange={(e) => set('install', e.target.checked)} />
                Install dependencies first <code className="text-xs text-muted">{installCmd}</code>
              </label>
              {info.scripts.build && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form.build} onChange={(e) => set('build', e.target.checked)} />
                  Build first <code className="text-xs text-muted">{pm} run build</code>
                </label>
              )}
            </div>
          </>
        )}
        <ErrorNote>{phase === 'form' ? error : ''}</ErrorNote>
      </div>

      <div className="space-y-3" style={{ display: phase === 'running' ? 'block' : 'none' }}>
        <StepList steps={[...preSteps, { label: `Start "${form?.name}" in PM2` }]} statuses={{ ...task.statuses, ...(creating ? { [preSteps.length]: { status: 'running' } } : {}) }} />
        <TaskOutput ref={output} className="h-72" />
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}
