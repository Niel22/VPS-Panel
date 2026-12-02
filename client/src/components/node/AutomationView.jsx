import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Bell, BellRing, Bot, CheckCircle2, GitBranch, Loader2, Power, RefreshCw, Send } from 'lucide-react';
import { api } from '../../lib/api.js';
import { Badge, Button, ErrorNote } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';

const desktopKey = (record) => `notify-desktop:${record.kind}:${record.key}`;
export const wantsDesktopNotice = (record) => localStorage.getItem(desktopKey(record)) === '1';

// Show a desktop notification when a deploy finishes while Serverly is in the background.
export function desktopNotice(record, title, body) {
  if (!wantsDesktopNotice(record) || !document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try { new Notification(title, { body }); } catch { /* ignore */ }
}

export default function AutomationView({ server, record, branches = [], defaultBranch, onChanged }) {
  const base = `/api/servers/${server.id}`;
  const [status, setStatus] = useState(null);
  const [branch, setBranch] = useState(defaultBranch || branches[0] || 'main');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [webhook, setWebhook] = useState('');
  const [desktop, setDesktop] = useState(() => wantsDesktopNotice(record));
  const [confirmOff, setConfirmOff] = useState(false);
  const qs = `kind=${record.kind}&key=${encodeURIComponent(record.key)}`;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const load = useCallback(() => api.get(`${base}/autodeploy/status?${qs}`).then((s) => {
    setStatus(s);
    if (s.branch) setBranch(s.branch);
    if (s.imported) onChangedRef.current?.();
  }).catch((e) => setError(e.message)), [base, qs]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!status?.branch && defaultBranch) setBranch(defaultBranch); }, [defaultBranch, status?.branch]);

  async function act(key, fn, ok) {
    setBusy(key);
    setError('');
    try {
      await fn();
      if (ok) toast.success(ok);
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }
  const enable = () => act('enable', () => api.post(`${base}/autodeploy/enable`, { ...record, branch }), `Auto-deploy is watching ${branch}`);

  async function toggleDesktop(on) {
    if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      const p = await Notification.requestPermission();
      if (p !== 'granted') return toast.error('Notifications are blocked for Serverly in your browser settings');
    }
    localStorage.setItem(desktopKey(record), on ? '1' : '0');
    setDesktop(on);
  }

  if (!status) return error ? <ErrorNote>{error}</ErrorNote> : <Loader2 className="m-4 size-4 animate-spin text-muted" />;

  return (
    <div className="space-y-4">
      {/* Auto-deploy */}
      <div className="rounded-lg border border-line p-3.5">
        <div className="flex items-center gap-2">
          <Bot className="size-4 text-accent" />
          <span className="text-[13px] font-semibold">Deploy automatically on push</span>
          {status.enabled && <Badge tone="ok" icon={CheckCircle2}>on</Badge>}
        </div>

        {!status.enabled ? (
          <>
            <p className="mt-2 text-[12.5px] text-muted">
              The server checks the branch every minute and deploys new commits with these same steps{record.kind ? '' : ''} — including smart skips and, with releases on, the zero-downtime switch and health check. Nothing is exposed to the internet: the server polls Git itself.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <span className="text-[12.5px] text-muted">Watch</span>
              <select className="input !h-7 !w-auto font-mono text-[12px]" value={branch} onChange={(e) => setBranch(e.target.value)}>
                {[...new Set([branch, ...branches])].map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <span className="flex-1" />
              <Button variant="primary" icon={Power} loading={busy === 'enable'} onClick={enable}>Turn on</Button>
            </div>
          </>
        ) : (
          <div className="mt-2 space-y-2.5">
            <p className="flex items-center gap-1.5 text-[12.5px] text-muted">
              <GitBranch className="size-3.5" /> Watching <code>origin/{status.branch}</code> every minute as <b className="text-fg">{status.owner}</b> · {status.mode === 'releases' ? 'zero-downtime releases' : 'updates in place'}
            </p>
            {!status.cronInstalled && <Warn>The schedule (cron entry) is missing on the server. Click “Update” to reinstall it.</Warn>}
            {status.fetchError && <Warn>Last check couldn’t fetch from Git: {status.fetchError.split('\n')[0]}</Warn>}
            {status.blockedCommits > 0 && (
              <Warn action={<Button size="xs" loading={busy === 'retry'} onClick={() => act('retry', () => api.post(`${base}/autodeploy/retry`, record), 'It will try again within a minute')}>Retry</Button>}>
                The latest commit failed to deploy, so it won’t be retried automatically. Push a fix, or retry.
              </Warn>
            )}
            {status.stale && (
              <Warn action={<Button size="xs" loading={busy === 'enable'} onClick={enable}>Update</Button>}>
                The deploy steps or release settings changed since auto-deploy was set up. Update it so the server uses the new ones.
              </Warn>
            )}
            {status.skippedRoot?.length > 0 && <p className="text-[11.5px] text-faint">Runs without root, so these steps are skipped automatically: {status.skippedRoot.join(', ')}.</p>}
            <div className="flex items-center gap-2 pt-1">
              <span className="text-[11.5px] text-faint">Automatic runs show up in History marked “auto”.</span>
              <span className="flex-1" />
              <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy === 'enable'} onClick={enable}>Update</Button>
              <Button size="sm" variant="ghost" icon={Power} onClick={() => setConfirmOff(true)}>Turn off</Button>
            </div>
          </div>
        )}
      </div>

      {/* Notifications */}
      <div className="rounded-lg border border-line p-3.5">
        <div className="flex items-center gap-2">
          <Bell className="size-4 text-accent" />
          <span className="text-[13px] font-semibold">Notifications</span>
        </div>
        <div className="mt-3">
          <label className="label">Slack, Discord or Telegram webhook</label>
          <div className="flex gap-1.5">
            <input className="input font-mono text-[12px]" placeholder={status.notify?.webhook ? `saved (${status.notify.webhook}) — paste to replace` : 'https://hooks.slack.com/services/…'} value={webhook} onChange={(e) => setWebhook(e.target.value)} />
            <Button size="sm" loading={busy === 'hook'} disabled={!webhook.trim()} onClick={() => act('hook', async () => {
              const r = await api.put(`${base}/notify/settings`, { ...record, webhook: webhook.trim() });
              setWebhook('');
              if (r.autodeployNeedsUpdate) await api.post(`${base}/autodeploy/enable`, { ...record, branch: status.branch });
            }, 'Webhook saved')}>Save</Button>
            <Button size="sm" variant="ghost" icon={Send} loading={busy === 'test'} disabled={!webhook.trim() && !status.notify?.webhook} onClick={() => act('test', () => api.post(`${base}/notify/test`, { ...record, webhook: webhook.trim() || undefined }), 'Test message sent')}>Test</Button>
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted">
            Sent after every deploy — manual ones from Serverly, automatic ones from the server. Telegram: use
            <code className="mx-1">https://api.telegram.org/bot&lt;token&gt;/sendMessage?chat_id=&lt;id&gt;</code>.
            {status.notify?.webhook && <button className="ml-1 text-bad hover:underline" onClick={() => act('hook', () => api.put(`${base}/notify/settings`, { ...record, webhook: '' }), 'Webhook removed')}>Remove webhook</button>}
          </p>
        </div>
        <label className="mt-3 flex items-center gap-2 text-[12.5px]">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={desktop} onChange={(e) => toggleDesktop(e.target.checked)} />
          <BellRing className="size-3.5 text-muted" /> Desktop notification when a deploy finishes while Serverly is in the background
        </label>
      </div>

      <ErrorNote>{error}</ErrorNote>

      {confirmOff && (
        <ConfirmModal title="Turn off auto-deploy?" confirmText="Turn off" onClose={() => setConfirmOff(false)}
          onConfirm={() => act('off', () => api.post(`${base}/autodeploy/disable`, record), 'Auto-deploy is off')}>
          <p>The server stops watching <code>{status.branch}</code>. Past automatic runs stay in History.</p>
        </ConfirmModal>
      )}
    </div>
  );
}

function Warn({ children, action }) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-[12.5px] text-warn">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span className="flex-1">{children}</span>
      {action}
    </div>
  );
}
