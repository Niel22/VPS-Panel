import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, Download, ExternalLink, FileCog, Globe, Loader2, Lock, LockOpen, MoreHorizontal, Plus, Power, PowerOff,
  RefreshCw, ShieldAlert, ShieldCheck, Stethoscope, Trash2,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { Button, EmptyState, Modal } from '../ui.jsx';
import { ConfirmModal, ContextMenu, toast } from '../dialogs.jsx';
import { TaskOutput, useTask } from '../node/useTask.jsx';
import { AddSiteModal, SslModal } from './DomainDialogs.jsx';

const TYPE_LABEL = { proxy: 'Node / proxy', laravel: 'Laravel', php: 'PHP', static: 'Static' };

function daysLeft(iso) {
  return iso ? Math.floor((new Date(iso) - Date.now()) / 86400000) : null;
}

function SslBadge({ site, onGet }) {
  if (!site.ssl) {
    return (
      <button onClick={onGet} className="flex items-center gap-1 rounded-md border border-warn/40 px-2 py-0.5 text-xs text-warn hover:bg-warn/10" disabled={!site.names.length}>
        <LockOpen className="size-3" /> No HTTPS — add
      </button>
    );
  }
  const d = daysLeft(site.certExpires);
  if (d == null) return <span className="flex items-center gap-1 text-xs text-ok"><Lock className="size-3" /> HTTPS</span>;
  const tone = d < 0 ? 'text-bad' : d < 14 ? 'text-warn' : 'text-ok';
  return (
    <span className={`flex items-center gap-1 text-xs ${tone}`} title={`${site.certIssuer || ''} · expires ${new Date(site.certExpires).toLocaleDateString()}`}>
      <Lock className="size-3" /> {d < 0 ? 'Expired!' : `${d} days left`}
    </span>
  );
}

export default function DomainsPanel({ server, active, onOpenFiles }) {
  const base = `/api/servers/${server.id}/domains`;
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [menu, setMenu] = useState(null);
  const [dialog, setDialog] = useState(null);
  const connected = server.status === 'connected';
  const output = useRef(null);
  const task = useTask(server.id, output);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setInfo(await api.get(base));
      setError('');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    if (active && connected && !info) load();
  }, [active, connected, info, load]);

  async function call(key, fn, ok) {
    setBusy(key);
    try {
      const r = await fn();
      if (ok) toast.success(ok);
      await load();
      return r;
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  if (!info) {
    return <div className="flex h-full items-center justify-center p-6 text-sm text-muted">{error ? <div className="text-center"><p className="mb-3">{error}</p><Button icon={RefreshCw} onClick={load}>Try again</Button></div> : <Loader2 className="size-5 animate-spin" />}</div>;
  }

  if (!info.nginx.installed) {
    return (
      <EmptyState icon={Globe} title="Nginx isn't installed" className="h-full"
        action={info.canRoot
          ? <Button variant="primary" icon={Download} loading={busy === 'nginx'} onClick={() => call('nginx', () => api.post(`${base}/install/nginx`), 'Nginx installed')}>Install Nginx</Button>
          : <span className="text-[13px] text-warn">Installing needs root — add your sudo password in the server settings.</span>}>
        Nginx is the web server that sends visitors on your domains to the right app.
        {info.apache && ' This server has Apache — this section manages Nginx only, so use the terminal for Apache sites.'}
      </EmptyState>
    );
  }

  const sites = info.sites;
  const expiring = sites.filter((s) => s.enabled && s.ssl && daysLeft(s.certExpires) != null && daysLeft(s.certExpires) < 14);
  const sslFor = (site) => (info.certbot.installed ? setDialog({ kind: 'ssl', site }) : setDialog({ kind: 'certbot', site }));

  function menuFor(s) {
    const certName = s.cert?.match(/\/live\/([^/]+)\//)?.[1];
    return [
      s.names[0] && { label: `Open ${s.ssl ? 'https' : 'http'}://${s.names[0]}`, icon: ExternalLink, onClick: () => window.open(`${s.ssl ? 'https' : 'http'}://${s.names[0]}`, '_blank', 'noopener') },
      { label: 'Edit Nginx config', icon: FileCog, onClick: () => onOpenFiles(s.path.replace(/\/[^/]+$/, ''), s.path, { admin: true }) },
      s.root && { label: 'Open site folder', icon: Globe, onClick: () => onOpenFiles(s.root) },
      '-',
      s.names.length > 0 && { label: s.ssl ? 'Renew / change certificate' : 'Add HTTPS (free)', icon: ShieldCheck, onClick: () => sslFor(s) },
      s.enabled
        ? { label: 'Disable site', icon: PowerOff, onClick: () => call(`dis-${s.file}`, () => api.post(`${base}/sites/${encodeURIComponent(s.file)}/disable`), `${s.names[0] || s.file} disabled`) }
        : { label: 'Enable site', icon: Power, onClick: () => call(`en-${s.file}`, () => api.post(`${base}/sites/${encodeURIComponent(s.file)}/enable`), `${s.names[0] || s.file} enabled`) },
      '-',
      { label: 'Delete site', icon: Trash2, danger: true, onClick: () => setDialog({ kind: 'delete', site: s, certName }) },
    ];
  }

  async function runRootTask(label, command) {
    setDialog({ kind: 'output', label });
    const r = await task.run('/', [{ label, command }], { runAs: 'root' });
    if (r.ok) toast.success(`${label}: done`);
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2.5 text-xs">
        <span className={`rounded-md px-2 py-0.5 font-medium ${info.nginx.active ? 'bg-ok/15 text-ok' : 'bg-bad/15 text-bad'}`}>Nginx {info.nginx.version} · {info.nginx.active ? 'running' : 'stopped'}</span>
        {info.certbot.installed
          ? <span className="rounded-md bg-panel-2 px-2 py-0.5">certbot {info.certbot.version} · {info.certbot.autoRenew ? 'auto-renew on' : <span className="text-warn">auto-renew timer not active</span>}</span>
          : <span className="rounded-md bg-panel-2 px-2 py-0.5 text-muted">certbot not installed</span>}
        <span className="flex-1" />
        {info.canRoot && (
          <>
            <Button size="sm" variant="ghost" icon={Stethoscope} loading={busy === 'test'} onClick={async () => {
              setBusy('test');
              try {
                const r = await api.post(`${base}/test`);
                setDialog({ kind: 'test', ...r });
              } catch (e) { toast.error(e.message); } finally { setBusy(''); }
            }}>Test config</Button>
            <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy === 'reload'} onClick={() => call('reload', () => api.post(`${base}/reload`), 'Nginx reloaded')}>Reload Nginx</Button>
            {info.certbot.installed && <Button size="sm" variant="ghost" icon={ShieldCheck} onClick={() => runRootTask('Test certificate renewal', 'certbot renew --dry-run')}>Test renewal</Button>}
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'add' })}>Add domain</Button>
          </>
        )}
        <Button size="icon" variant="ghost" icon={RefreshCw} onClick={load} className={loading ? '[&>svg]:animate-spin' : ''} title="Refresh list" />
      </div>

      {!info.canRoot && (
        <div className="flex items-start gap-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-sm text-warn">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" /> You can see your sites, but adding or changing them needs root. Add your sudo password in the server settings.
        </div>
      )}
      {expiring.length > 0 && (
        <div className="flex items-center gap-2 border-b border-bad/30 bg-bad/10 px-4 py-2 text-sm text-bad">
          <ShieldAlert className="size-4" /> Certificate expiring soon: {expiring.map((s) => s.names[0]).join(', ')}. {info.certbot.autoRenew ? 'Auto-renew should handle it — run “Test renewal” to check.' : 'Auto-renew is not active!'}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-panel text-xs text-muted">
            <tr className="border-b border-line text-left">
              <th className="py-2 pl-4 font-medium">Domain</th>
              <th className="w-32 py-2 font-medium">Type</th>
              <th className="py-2 font-medium">Goes to</th>
              <th className="w-40 py-2 font-medium">HTTPS</th>
              <th className="w-24 py-2 font-medium">Status</th>
              <th className="w-12" />
            </tr>
          </thead>
          <tbody>
            {sites.map((s) => (
              <tr key={s.file} className={`border-b border-line/50 hover:bg-panel-2/60 ${s.enabled ? '' : 'opacity-60'}`}>
                <td className="max-w-0 py-2 pl-4">
                  <div className="truncate font-medium">{s.names[0] || (s.isDefault ? 'Default site (any unknown domain)' : s.file)}</div>
                  <div className="truncate text-xs text-muted">{s.names.slice(1).join(', ') || <span className="font-mono">{s.file}</span>}</div>
                </td>
                <td className="py-2"><span className="rounded bg-panel-2 px-1.5 py-0.5 text-xs">{TYPE_LABEL[s.type]}</span></td>
                <td className="max-w-0 truncate py-2 pr-3 font-mono text-xs text-muted">{s.type === 'proxy' ? s.proxy : s.root || '—'}</td>
                <td className="py-2">{info.canRoot ? <SslBadge site={s} onGet={() => sslFor(s)} /> : s.ssl ? 'yes' : 'no'}</td>
                <td className="py-2 text-xs">{s.enabled ? <span className="flex items-center gap-1 text-ok"><CheckCircle2 className="size-3" />Live</span> : <span className="text-muted">Disabled</span>}</td>
                <td className="py-2 pr-2">
                  {info.canRoot && <Button size="icon" variant="ghost" icon={MoreHorizontal} loading={busy.endsWith(s.file)} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right - 230, y: r.bottom + 4, s }); }} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {sites.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted">
            <Globe className="size-8 opacity-40" /> No sites configured yet.
            {info.canRoot && <Button variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'add' })}>Add your first domain</Button>}
          </div>
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuFor(menu.s)} onClose={() => setMenu(null)} />}

      {dialog?.kind === 'add' && (
        <AddSiteModal server={server} info={info} onClose={() => setDialog(null)} onCreated={async (domains) => {
          toast.success(`${domains[0]} is live on http://`);
          await load();
          setDialog(null);
        }} />
      )}
      {dialog?.kind === 'ssl' && <SslModal server={server} site={dialog.site} onClose={() => { setDialog(null); load(); }} onDone={() => { toast.success('HTTPS is on'); load(); }} />}
      {dialog?.kind === 'certbot' && (
        <ConfirmModal title="Install certbot?" confirmText="Install certbot" onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.post(`${base}/install/certbot`);
            toast.success('certbot installed');
            const site = dialog.site;
            await load();
            setTimeout(() => setDialog({ kind: 'ssl', site }));
          }}>
          <p>certbot gets free HTTPS certificates from Let’s Encrypt and renews them automatically. It isn’t installed on this server yet.</p>
        </ConfirmModal>
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmModal title={`Delete ${dialog.site.names[0] || dialog.site.file}?`} danger confirmText="Delete site" onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api.del(`${base}/sites/${encodeURIComponent(dialog.site.file)}${dialog.certName && dialog.deleteCert ? `?cert=${encodeURIComponent(dialog.certName)}` : ''}`);
            toast.success('Site deleted');
            load();
          }}>
          <p>The Nginx config <code>{dialog.site.path}</code> is removed and Nginx reloads. Your app and its files are not touched.</p>
          {dialog.certName && (
            <label className="flex items-center gap-2 text-fg">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" onChange={(e) => setDialog((d) => ({ ...d, deleteCert: e.target.checked }))} /> Also delete its certificate ({dialog.certName})
            </label>
          )}
        </ConfirmModal>
      )}
      {dialog?.kind === 'test' && (
        <Modal title={dialog.ok ? 'Nginx config is OK' : 'Nginx config has errors'} onClose={() => setDialog(null)} footer={<Button onClick={() => setDialog(null)}>Close</Button>}>
          <pre className={`overflow-x-auto rounded-lg p-3 font-mono text-xs whitespace-pre-wrap ${dialog.ok ? 'bg-ok/10 text-ok' : 'bg-bad/10 text-bad'}`}>{dialog.output}</pre>
          {!dialog.ok && <p className="mt-2 text-sm text-muted">Nginx keeps running with the last working config until this is fixed. Open the file named above with “Edit Nginx config”.</p>}
        </Modal>
      )}
      {dialog?.kind === 'output' && (
        <Modal title={dialog.label} width="max-w-2xl" onClose={task.running ? () => {} : () => setDialog(null)}
          footer={task.running ? <Button variant="danger" onClick={task.cancel}>Cancel</Button> : <Button onClick={() => setDialog(null)}>Close</Button>}>
          <TaskOutput ref={output} className="h-72" />
        </Modal>
      )}
    </div>
  );
}
