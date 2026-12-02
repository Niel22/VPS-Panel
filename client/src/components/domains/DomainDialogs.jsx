import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Globe, Hexagon, Feather, FileCode2, Loader2, Lock, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Button, ErrorNote, Modal } from '../ui.jsx';
import { StepList, TaskOutput, useTask } from '../node/useTask.jsx';

// ---------- DNS check ----------
export function DnsStatus({ serverId, domain }) {
  const [r, setR] = useState(null);
  useEffect(() => {
    setR(null);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain || '')) return;
    const t = setTimeout(() => {
      api.get(`/api/servers/${serverId}/domains/dns?domain=${encodeURIComponent(domain)}`).then(setR).catch(() => setR({ status: 'error' }));
    }, 500);
    return () => clearTimeout(t);
  }, [serverId, domain]);
  if (!domain) return null;
  if (!r) return <span className="flex items-center gap-1 text-xs text-muted"><Loader2 className="size-3 animate-spin" /> checking DNS…</span>;
  const ips = [...(r.a || []), ...(r.aaaa || [])].join(', ');
  const map = {
    ok: [CheckCircle2, 'text-ok', `points to this server (${ips})`],
    partial: [AlertTriangle, 'text-warn', `points here and elsewhere (${ips}) — remove the other records`],
    elsewhere: [XCircle, 'text-bad', `points to ${ips}, not this server (${(r.serverIps || []).join(', ') || '?'})`],
    none: [XCircle, 'text-bad', 'has no DNS record yet — add an A record pointing to this server'],
    error: [AlertTriangle, 'text-warn', 'could not be checked'],
  };
  const [Icon, color, text] = map[r.status] || map.error;
  return <span className={`flex items-center gap-1 text-xs ${color}`}><Icon className="size-3 shrink-0" /><b>{domain}</b>&nbsp;{text}</span>;
}

// ---------- Add a site ----------
const TYPES = [
  ['proxy', 'Node.js app', 'Forward to an app running on a port (PM2, Next.js, Express…)', Hexagon],
  ['laravel', 'Laravel', 'Serve a Laravel project’s public folder with PHP-FPM', Feather],
  ['php', 'PHP site', 'Any PHP site (WordPress, plain PHP)', FileCode2],
  ['static', 'Static site', 'HTML files or a built React/Vue app', Globe],
];

export function AddSiteModal({ server, info, onClose, onCreated }) {
  const base = `/api/servers/${server.id}`;
  const [form, setForm] = useState({ domain: '', www: true, type: 'proxy', port: '', root: '', phpSocket: info.phpSockets[0] || '', maxBody: '20M', websocket: true, spa: true });
  const [apps, setApps] = useState([]);
  const [projects, setProjects] = useState([]);
  const [preview, setPreview] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api.get(`${base}/node/apps`).then((list) => {
      const seen = new Map();
      for (const a of list) if (a.port && !seen.has(a.name)) seen.set(a.name, a.port);
      setApps([...seen.entries()]);
    }).catch(() => {});
    api.get(`${base}/laravel/projects`).then((r) => setProjects(r.projects)).catch(() => {});
  }, [base]);

  const domain = form.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const domains = domain ? [domain, ...(form.www && !domain.startsWith('www.') && domain.split('.').length === 2 ? [`www.${domain}`] : [])] : [];
  const body = { ...form, domains };

  useEffect(() => {
    if (!domains.length) return setPreview('');
    const t = setTimeout(() => api.post(`${base}/domains/preview`, body).then((r) => setPreview(r.config)).catch((e) => setPreview(`# ${e.message}`)), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(body)]);

  async function create(overwrite = false) {
    setBusy(true);
    setError('');
    try {
      await api.post(`${base}/domains/sites`, { ...body, overwrite });
      onCreated(domains);
    } catch (e) {
      if (e.code === 'EXISTS' && window.confirm(`${e.message}.\n\nReplace it?`)) return create(true);
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Add a domain" width="max-w-2xl" onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!domains.length} onClick={() => create()}>Create site</Button></>}>
      <div className="space-y-4">
        <div>
          <label className="label">Domain</label>
          <input className="input font-mono" placeholder="example.com or api.example.com" value={form.domain} onChange={(e) => set('domain', e.target.value)} autoFocus />
          <div className="mt-1.5 space-y-1">
            {domains.map((d) => <DnsStatus key={d} serverId={server.id} domain={d} />)}
          </div>
          {domain.split('.').length === 2 && !domain.startsWith('www.') && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form.www} onChange={(e) => set('www', e.target.checked)} /> Also serve www.{domain}
            </label>
          )}
        </div>

        <div>
          <label className="label">What should it serve?</label>
          <div className="grid grid-cols-2 gap-2">
            {TYPES.map(([id, title, desc, Icon]) => (
              <button key={id} type="button" onClick={() => set('type', id)}
                className={`flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition ${form.type === id ? 'border-accent bg-accent/10' : 'border-line hover:bg-panel-2'}`}>
                <Icon className="mt-0.5 size-4 shrink-0 text-accent" />
                <span><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-muted">{desc}</span></span>
              </button>
            ))}
          </div>
        </div>

        {form.type === 'proxy' && (
          <div>
            <label className="label">App port</label>
            <div className="flex flex-wrap items-center gap-2">
              <input className="input !w-32 font-mono" placeholder="3000" value={form.port} onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))} />
              {apps.map(([name, port]) => (
                <button key={name} type="button" onClick={() => set('port', String(port))} className={`rounded-md border px-2 py-1 text-xs ${String(port) === form.port ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-panel-2'}`}>
                  {name} :{port}
                </button>
              ))}
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form.websocket} onChange={(e) => set('websocket', e.target.checked)} /> Support WebSockets (socket.io, live updates)
            </label>
          </div>
        )}

        {form.type !== 'proxy' && (
          <div>
            <label className="label">{form.type === 'laravel' ? 'Laravel public folder' : 'Folder to serve'}</label>
            <input className="input font-mono" placeholder={form.type === 'laravel' ? '/var/www/shop/public' : '/var/www/site'} value={form.root} onChange={(e) => set('root', e.target.value)} />
            {form.type === 'laravel' && projects.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {projects.map((p) => (
                  <button key={p.path} type="button" onClick={() => set('root', `${p.path}/public`)} className={`rounded-md border px-2 py-1 text-xs ${form.root === `${p.path}/public` ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-panel-2'}`}>
                    {p.name}
                  </button>
                ))}
              </div>
            )}
            {form.type === 'static' && (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={form.spa} onChange={(e) => set('spa', e.target.checked)} /> Single-page app (send unknown URLs to index.html — React/Vue routers)
              </label>
            )}
          </div>
        )}

        {(form.type === 'laravel' || form.type === 'php') && (
          <div>
            <label className="label">PHP version (PHP-FPM socket)</label>
            {info.phpSockets.length ? (
              <select className="input font-mono" value={form.phpSocket} onChange={(e) => set('phpSocket', e.target.value)}>
                {info.phpSockets.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            ) : (
              <>
                <input className="input font-mono" placeholder="/run/php/php8.3-fpm.sock or 127.0.0.1:9000" value={form.phpSocket} onChange={(e) => set('phpSocket', e.target.value)} />
                <p className="mt-1 text-xs text-warn">No PHP-FPM socket found — is PHP-FPM installed and running?</p>
              </>
            )}
          </div>
        )}

        <div className="w-48">
          <label className="label">Max upload size</label>
          <select className="input" value={form.maxBody} onChange={(e) => set('maxBody', e.target.value)}>
            {['2M', '20M', '50M', '100M', '500M', '1G'].map((s) => <option key={s} value={s}>{s.replace('M', ' MB').replace('G', ' GB')}</option>)}
          </select>
        </div>

        <div>
          <button type="button" className="flex items-center gap-1 text-xs font-medium text-muted hover:text-fg" onClick={() => setShowPreview((v) => !v)}>
            {showPreview ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Nginx config that will be created
          </button>
          {showPreview && <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-panel-2 p-3 font-mono text-[11.5px] leading-relaxed">{preview || '# enter a domain'}</pre>}
        </div>
        <p className="text-xs text-muted">The config is tested with <code>nginx -t</code> before going live — if anything is wrong, nothing changes. Add HTTPS afterwards with one click.</p>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

// ---------- SSL ----------
export function SslModal({ server, site, onClose, onDone }) {
  const base = `/api/servers/${server.id}/domains`;
  const [email, setEmail] = useState(() => localStorage.getItem('le-email') || '');
  const [chosen, setChosen] = useState(() => new Set(site.names.filter((n) => !n.startsWith('*.'))));
  const [redirect, setRedirect] = useState(true);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState('form');
  const output = useRef(null);
  const task = useTask(server.id, output);
  const list = site.names.filter((n) => !n.startsWith('*.'));

  async function go() {
    setError('');
    try {
      const { command } = await api.post(`${base}/ssl-command`, { domains: [...chosen], email, redirect });
      localStorage.setItem('le-email', email);
      setPhase('running');
      const r = await task.run('/', [{ label: `Get certificate for ${[...chosen].join(', ')}`, command }], { runAs: 'root' });
      if (r.ok) onDone();
      else setError('Certbot failed — see the output. The most common cause is DNS not pointing to this server yet, or port 80 blocked by a firewall.');
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <Modal title={`HTTPS for ${site.names[0] || site.file}`} width="max-w-2xl" onClose={task.running ? () => {} : onClose}
      footer={task.running ? <Button variant="danger" onClick={task.cancel}>Cancel</Button> : (
        <>
          <Button variant="ghost" onClick={onClose}>{task.result?.ok ? 'Done' : 'Close'}</Button>
          {!task.result?.ok && <Button variant="primary" icon={Lock} disabled={!chosen.size || !email} onClick={go}>{phase === 'running' ? 'Try again' : 'Get free certificate'}</Button>}
        </>
      )}>
      <div className="space-y-4" style={{ display: phase === 'form' ? 'block' : 'none' }}>
        <p className="text-sm text-muted">Gets a free certificate from Let’s Encrypt with certbot, sets up HTTPS in this site’s Nginx config and renews it automatically every ~60 days.</p>
        <div>
          <label className="label">Domains</label>
          <div className="space-y-1.5">
            {list.map((d) => (
              <div key={d} className="flex items-center gap-2">
                <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={chosen.has(d)} onChange={() => setChosen((s) => { const n = new Set(s); n.has(d) ? n.delete(d) : n.add(d); return n; })} />
                <DnsStatus serverId={server.id} domain={d} />
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-xs text-muted">Every domain must point to this server, and port 80 must be open, or Let’s Encrypt can’t verify it.</p>
        </div>
        <div>
          <label className="label">Your email (for expiry warnings from Let’s Encrypt)</label>
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={redirect} onChange={(e) => setRedirect(e.target.checked)} /> Redirect all http:// visitors to https:// (recommended)
        </label>
        <ErrorNote>{error}</ErrorNote>
      </div>
      <div className="space-y-3" style={{ display: phase === 'running' ? 'block' : 'none' }}>
        <StepList steps={[{ label: 'Request & install certificate' }]} statuses={task.statuses} />
        <TaskOutput ref={output} className="h-72" />
        {task.result?.ok && <div className="flex items-center gap-2 text-sm text-ok"><ShieldCheck className="size-4" /> HTTPS is on.</div>}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}
