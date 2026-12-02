import { useRef, useState } from 'react';
import { CheckCircle2, Copy, ExternalLink, Feather, GitBranch, Hexagon, KeyRound, Loader2 } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Button, ErrorNote, Modal } from '../ui.jsx';
import { toast } from '../dialogs.jsx';
import { StepList, TaskOutput, useTask } from '../node/useTask.jsx';

const STEPS = ['Repository', 'Access', 'Clone'];

// Connect a Git repo: URL → deploy key (private repos) → test → clone.
export default function ConnectRepoWizard({ server, onClose, onDone }) {
  const base = `/api/servers/${server.id}`;
  const me = server.info?.user || '';
  const [stage, setStage] = useState(0);
  const [url, setUrl] = useState('');
  const [owner, setOwner] = useState(me);
  const [dir, setDir] = useState('');
  const [key, setKey] = useState(null); // { needed, publicKey, addKeyUrl, repo }
  const [access, setAccess] = useState(null); // { ok, branches, defaultBranch, error }
  const [branch, setBranch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cloneSteps, setCloneSteps] = useState([]);
  const [detected, setDetected] = useState(null);
  const output = useRef(null);
  const task = useTask(server.id, output);

  const repoName = (url.match(/([\w.-]+?)(\.git)?\/?$/) || [])[1] || '';

  async function next() {
    setError('');
    setBusy(true);
    try {
      if (stage === 0) {
        const k = await api.post(`${base}/git/deploy-key`, { url: url.trim(), user: owner });
        setKey(k);
        if (!dir) setDir(server.info?.isRoot || owner !== me ? `/var/www/${k.repo.repo}` : `/home/${owner}/${k.repo.repo}`);
        setStage(1);
        if (!k.needed) await test();
      } else if (stage === 1) {
        await test();
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    const r = await api.post(`${base}/git/test`, { url: url.trim(), user: owner });
    setAccess(r);
    if (r.ok) setBranch(r.defaultBranch || r.branches[0] || '');
  }

  async function clone() {
    setError('');
    setBusy(true);
    try {
      const plan = await api.post(`${base}/git/clone-plan`, { url: url.trim(), user: owner, dir: dir.trim(), branch });
      setCloneSteps(plan.steps);
      setStage(2);
      const r = await task.run(plan.cwd, plan.steps, { runAs: plan.runAs });
      if (r.ok) setDetected(await api.get(`${base}/git/detect?path=${encodeURIComponent(plan.cwd)}`));
      else setError('Cloning failed — see the output above.');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast.success('Copied'));

  return (
    <Modal title="Connect a Git repository" description="Clone your code onto the server so Serverly can deploy it." width="max-w-2xl" onClose={task.running ? () => {} : onClose}
      footer={
        stage < 2 ? (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            {stage === 1 && access?.ok ? (
              <Button variant="primary" icon={GitBranch} loading={busy} disabled={!dir.trim() || !branch} onClick={clone}>Clone {branch}</Button>
            ) : (
              <Button variant="primary" loading={busy} disabled={!url.trim() || !owner.trim()} onClick={next}>{stage === 0 ? 'Continue' : key?.needed ? 'I’ve added the key — test access' : 'Test access'}</Button>
            )}
          </>
        ) : task.running ? <Button variant="danger" onClick={task.cancel}>Cancel</Button> : <Button onClick={onClose}>Close</Button>
      }>
      <div className="space-y-4">
        <ol className="flex items-center gap-2 text-[12px]">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-2">
              <span className={`flex size-5 items-center justify-center rounded-full text-[10.5px] font-semibold ${i < stage ? 'bg-ok text-white' : i === stage ? 'bg-accent text-white' : 'bg-panel-3 text-muted'}`}>{i < stage ? '✓' : i + 1}</span>
              <span className={i === stage ? 'font-medium' : 'text-muted'}>{s}</span>
              {i < STEPS.length - 1 && <span className="mx-1 h-px w-8 bg-line" />}
            </li>
          ))}
        </ol>

        {stage === 0 && (
          <div className="space-y-3">
            <div>
              <label className="label">Repository URL</label>
              <input className="input font-mono" placeholder="git@github.com:you/shop.git" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
              <p className="mt-1 text-[12px] text-muted">Use the <b>SSH</b> URL (git@…) for private repos — Serverly creates a read-only deploy key for it. HTTPS works for public repos.</p>
            </div>
            <div>
              <label className="label">Server user that will own the code</label>
              <input className="input !w-56 font-mono" value={owner} onChange={(e) => setOwner(e.target.value.trim())} />
              <p className="mt-1 text-[12px] text-muted">Usually your deploy user{me ? ` (you are ${me})` : ''}. Deploys run as this user.</p>
            </div>
          </div>
        )}

        {stage === 1 && (
          <div className="space-y-4">
            {key?.needed && (
              <div className="space-y-2 rounded-lg border border-line p-3">
                <div className="flex items-center gap-2 text-[13px] font-medium"><KeyRound className="size-4 text-accent" /> Add this deploy key to {key.repo.owner}/{key.repo.repo}</div>
                <ol className="list-decimal space-y-1 pl-5 text-[12.5px] text-muted">
                  <li>Copy the key below.</li>
                  <li>Open the repository’s deploy keys page{key.addKeyUrl ? '' : ' (Settings → Deploy keys)'}, add it with any title, and leave “write access” off.</li>
                  <li>Come back and test access.</li>
                </ol>
                <div className="flex gap-1.5">
                  <code className="block min-w-0 flex-1 truncate rounded-md border border-line bg-panel-2 px-2 py-1.5 text-[11.5px]" title={key.publicKey}>{key.publicKey}</code>
                  <Button size="sm" icon={Copy} onClick={() => copy(key.publicKey)}>Copy</Button>
                  {key.addKeyUrl && <Button size="sm" icon={ExternalLink} onClick={() => window.open(key.addKeyUrl, '_blank', 'noopener')}>Open</Button>}
                </div>
              </div>
            )}
            {busy && !access && <div className="flex items-center gap-2 text-[13px] text-muted"><Loader2 className="size-4 animate-spin" /> Testing access…</div>}
            {access && !access.ok && <ErrorNote>{access.error}</ErrorNote>}
            {access?.ok && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-[13px] text-ok"><CheckCircle2 className="size-4" /> Serverly can read this repository.</div>
                <div className="grid grid-cols-[1fr_200px] gap-3">
                  <div>
                    <label className="label">Clone into (new, empty folder)</label>
                    <input className="input font-mono" value={dir} onChange={(e) => setDir(e.target.value)} placeholder={`/var/www/${repoName}`} />
                  </div>
                  <div>
                    <label className="label">Branch</label>
                    <select className="input font-mono" value={branch} onChange={(e) => setBranch(e.target.value)}>
                      {access.branches.map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        <div style={{ display: stage === 2 ? 'block' : 'none' }} className="space-y-3">
          <StepList steps={cloneSteps} statuses={task.statuses} />
          <TaskOutput ref={output} className="h-56" />
          {detected && (
            <div className="rounded-lg border border-ok/30 bg-ok/5 p-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-ok"><CheckCircle2 className="size-4" /> Cloned into {dir}</div>
              <p className="mt-1 text-[12.5px] text-muted">Next, set it up so it runs and can be deployed:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {detected.laravel && <Button variant="primary" icon={Feather} onClick={() => onDone({ type: 'laravel', dir: dir.trim() })}>Set up as Laravel project</Button>}
                {detected.node && !detected.laravel && <Button variant="primary" icon={Hexagon} onClick={() => onDone({ type: 'node', dir: dir.trim() })}>Start it as a Node.js app</Button>}
                {!detected.laravel && !detected.node && <Button onClick={() => onDone({ type: 'files', dir: dir.trim() })}>Open in Files</Button>}
              </div>
            </div>
          )}
        </div>

        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}
