import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowUpCircle, CalendarClock, CheckCircle2, Download, Eraser, Flame, HardDrive, Loader2, Pencil, Plus, Power,
  RefreshCw, RotateCw, Shield, ShieldCheck, ShieldOff, Trash2, Wrench,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes, duration } from '../../lib/format.js';
import { Button, Card, ErrorNote, Modal, ProgressBar } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';
import { StepList, TaskOutput, useTask } from '../node/useTask.jsx';
import { describe, parseCron, serializeCron, validSchedule } from './cron.js';

// Runs server-defined steps as root with live output.
function TaskModal({ server, title, stepsUrl, onClose, onDone }) {
  const output = useRef(null);
  const task = useTask(server.id, output);
  const [steps, setSteps] = useState(null);
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    api.get(stepsUrl).then(async (r) => {
      setSteps(r.steps);
      const res = await task.run('/', r.steps, { runAs: 'root' });
      if (res.ok) onDone?.();
    }).catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Modal title={title} width="max-w-3xl" onClose={task.running ? () => {} : onClose}
      footer={task.running ? <Button variant="danger" onClick={task.cancel}>Cancel</Button> : <Button onClick={onClose}>Close</Button>}>
      <div className="space-y-3">
        {steps && <StepList steps={steps} statuses={task.statuses} />}
        <TaskOutput ref={output} className="h-80" />
        {task.result?.ok && <div className="flex items-center gap-2 text-sm text-ok"><CheckCircle2 className="size-4" /> Done.</div>}
        {task.result && !task.result.ok && !task.result.cancelled && <ErrorNote>Something failed — the output above shows why.</ErrorNote>}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

// ---------------- Updates ----------------
function UpdatesTab({ server, base, overview, reloadOverview, runTask, onReboot }) {
  const [updates, setUpdates] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(() => api.get(`${base}/updates`).then(setUpdates).catch((e) => toast.error(e.message)), [base]);
  useEffect(() => { load(); }, [load]);
  const pk = updates?.packages || [];
  const security = pk.filter((p) => p.security).length;
  const last = overview.lastRefresh ? duration(Date.now() / 1000 - overview.lastRefresh) : null;
  const diskPct = overview.disk.total ? (overview.disk.used / overview.disk.total) * 100 : 0;
  const after = () => { load(); reloadOverview(); };

  return (
    <div className="space-y-4 p-5">
      {overview.rebootRequired && (
        <div className="flex items-center gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-warn">
          <AlertTriangle className="size-5 shrink-0" />
          <span className="flex-1">A restart is needed to finish installing updates{overview.rebootPkgs.length ? ` (${overview.rebootPkgs.slice(0, 4).join(', ')}${overview.rebootPkgs.length > 4 ? '…' : ''})` : ''}.</span>
          {overview.canRoot && <Button size="sm" icon={Power} onClick={onReboot}>Restart server</Button>}
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        <Card title="Updates" icon={ArrowUpCircle}>
          <div className="pt-1 text-2xl font-semibold">{updates ? pk.length : '…'}</div>
          <div className="text-xs text-muted">{updates ? `${security} security update${security === 1 ? '' : 's'}` : 'checking'}{last ? ` · lists refreshed ${last} ago` : ''}</div>
        </Card>
        <Card title="Disk" icon={HardDrive}>
          <div className="pt-1 text-2xl font-semibold">{bytes(overview.disk.free)} <span className="text-sm font-normal text-muted">free</span></div>
          <div className="mt-2"><ProgressBar value={diskPct} tone={diskPct > 90 ? 'bad' : diskPct > 75 ? 'warn' : 'ok'} /></div>
        </Card>
        <Card title="Automatic security updates" icon={ShieldCheck}>
          <div className={`pt-1 text-lg font-semibold ${overview.autoUpdates ? 'text-ok' : 'text-warn'}`}>{overview.autoUpdates ? 'On' : 'Off'}</div>
          <div className="text-xs text-muted">{overview.autoUpdates ? 'The server installs security fixes on its own.' : overview.pm === 'apt' ? 'Install “unattended-upgrades” to turn this on.' : 'Install “dnf-automatic” to turn this on.'}</div>
        </Card>
      </div>

      {overview.canRoot ? (
        <div className="flex flex-wrap gap-2">
          <Button icon={RefreshCw} onClick={() => runTask('Check for updates', 'refresh', after)}>Check for updates</Button>
          <Button variant="primary" icon={Download} disabled={!pk.length} onClick={() => runTask(`Install ${pk.length} updates`, 'upgrade', after)}>Install all updates</Button>
          <Button icon={Eraser} onClick={() => runTask('Free up disk space', 'cleanup', after)}>Free up disk space</Button>
        </div>
      ) : <p className="text-sm text-warn">Installing updates needs root — add your sudo password in the server settings.</p>}

      {updates && (pk.length ? (
        <Card title={`Waiting to install (${pk.length})`} icon={ArrowUpCircle}>
          <table className="w-full text-sm">
            <tbody>
              {(showAll ? pk : pk.slice(0, 15)).map((p) => (
                <tr key={p.name} className="border-b border-line/50 last:border-0">
                  <td className="py-1.5 font-mono text-xs">{p.name}{p.security && <span className="ml-2 rounded bg-bad/15 px-1.5 py-0.5 text-[10px] font-semibold text-bad">SECURITY</span>}</td>
                  <td className="py-1.5 text-right font-mono text-xs text-muted">{p.from ? `${p.from} → ` : ''}{p.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pk.length > 15 && <button className="mt-2 text-xs text-accent hover:underline" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all ${pk.length}`}</button>}
        </Card>
      ) : <p className="flex items-center gap-2 text-sm text-ok"><CheckCircle2 className="size-4" /> Everything is up to date{last ? '' : ' (click “Check for updates” to be sure)'}.</p>)}
    </div>
  );
}

// ---------------- Software ----------------
function SoftwareTab({ server, base, onInstall }) {
  const [data, setData] = useState(null);
  const [versions, setVersions] = useState({});
  const load = useCallback(() => api.get(`${base}/software`).then(setData).catch((e) => toast.error(e.message)), [base]);
  useEffect(() => { load(); }, [load]);
  if (!data) return <div className="p-6"><Loader2 className="size-5 animate-spin text-muted" /></div>;
  const installed = Object.fromEntries(data.items.map((i) => [i.id, i.installed]));
  const groups = [...new Set(data.items.map((i) => i.group))];
  return (
    <div className="space-y-5 p-5">
      {!data.canRoot && <p className="text-sm text-warn">Installing software needs root — add your sudo password in the server settings.</p>}
      {data.pm === 'none' && <p className="text-sm text-warn">No supported package manager (apt, dnf or yum) found on this server.</p>}
      {groups.map((g) => (
        <div key={g}>
          <div className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{g}</div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.items.filter((i) => i.group === g).map((i) => {
              const blockedBy = i.needs && !installed[i.needs] ? data.items.find((x) => x.id === i.needs)?.name : null;
              const conflict = i.conflicts && installed[i.conflicts] && !i.installed ? data.items.find((x) => x.id === i.conflicts)?.name : null;
              const v = versions[i.id] || i.defaultVersion;
              return (
                <div key={i.id} className="flex flex-col rounded-xl border border-line bg-panel p-3.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{i.name}</span>
                    {i.installed ? <span className="rounded bg-ok/15 px-1.5 py-0.5 text-[11px] font-medium text-ok">{i.version ? `v${i.version}` : 'installed'}</span> : <span className="text-[11px] text-muted">not installed</span>}
                  </div>
                  <p className="mt-1 flex-1 text-xs text-muted">{i.desc}</p>
                  <div className="mt-3 flex items-center gap-2">
                    {i.versions && (
                      <select className="input !w-auto !py-1 text-xs" value={v} onChange={(e) => setVersions((s) => ({ ...s, [i.id]: e.target.value }))}>
                        {i.versions.map((x) => <option key={x} value={x}>Node {x}{x === i.defaultVersion ? ' (LTS)' : ''}</option>)}
                      </select>
                    )}
                    <Button size="sm" variant={i.installed ? 'ghost' : 'primary'} icon={i.installed ? RotateCw : Download} disabled={!data.canRoot || !!blockedBy || !!conflict}
                      onClick={() => onInstall(i, v, load)}>
                      {i.installed ? (i.versions ? 'Install this version' : 'Reinstall / update') : 'Install'}
                    </Button>
                  </div>
                  {blockedBy && <p className="mt-1.5 text-[11px] text-warn">Install {blockedBy} first.</p>}
                  {conflict && <p className="mt-1.5 text-[11px] text-warn">{conflict} is installed — they can’t run together.</p>}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------- Firewall ----------------
const PRESETS = [
  ['SSH', { port: '22', proto: 'tcp' }],
  ['HTTP (80)', { port: '80', proto: 'tcp' }],
  ['HTTPS (443)', { port: '443', proto: 'tcp' }],
];

function FirewallTab({ server, base, onInstallUfw }) {
  const [fw, setFw] = useState(null);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState({ action: 'allow', port: '', proto: 'tcp', from: '' });
  const [confirm, setConfirm] = useState(null);
  const load = useCallback(() => api.get(`${base}/firewall`).then(setFw).catch((e) => toast.error(e.message)), [base]);
  useEffect(() => { load(); }, [load]);

  async function call(key, fn, ok) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      await load();
    } catch (e) {
      if (e.code === 'SSH_RULE') setConfirm({ kind: 'ssh-rule', num: key.replace('del-', ''), message: e.message });
      else toast.error(e.message);
    } finally {
      setBusy('');
    }
  }
  const addRule = (body, label) => call('add', () => api.post(`${base}/firewall/rule`, body), `${label || 'Rule'} added`);

  if (!fw) return <div className="p-6"><Loader2 className="size-5 animate-spin text-muted" /></div>;
  if (!fw.installed) {
    return (
      <div className="p-5">
        <Card title="Firewall" icon={Shield}>
          <p className="pt-1 text-sm text-muted">{fw.firewalld ? 'This server uses firewalld, which this tab doesn’t manage yet — use the Terminal (firewall-cmd).' : 'UFW (a simple firewall) isn’t installed.'}</p>
          {!fw.firewalld && fw.canRoot && <Button className="mt-3" variant="primary" icon={Download} onClick={() => onInstallUfw(load)}>Install UFW</Button>}
        </Card>
      </div>
    );
  }
  if (fw.needsRoot) return <p className="p-5 text-sm text-warn">The firewall can only be read and changed as root — add your sudo password in the server settings.</p>;
  const ports = fw.rules.map((r) => r.to);

  return (
    <div className="space-y-4 p-5">
      <Card title="Firewall (UFW)" icon={fw.active ? ShieldCheck : ShieldOff}>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <span className={`text-lg font-semibold ${fw.active ? 'text-ok' : 'text-warn'}`}>{fw.active ? 'On' : 'Off'}</span>
          <span className="flex-1 text-xs text-muted">{fw.active ? fw.defaults : 'All ports are open to the internet. Turning it on blocks every port you haven’t allowed below.'}</span>
          {fw.active
            ? <Button icon={ShieldOff} loading={busy === 'toggle'} onClick={() => setConfirm({ kind: 'disable' })}>Turn off</Button>
            : <Button variant="primary" icon={ShieldCheck} loading={busy === 'toggle'} onClick={() => setConfirm({ kind: 'enable' })}>Turn on</Button>}
        </div>
      </Card>

      <Card title="Rules" icon={Shield}>
        {fw.rules.length === 0 ? <p className="pt-1 text-sm text-muted">No rules yet.</p> : (
          <table className="w-full text-sm">
            <thead className="text-xs text-muted"><tr className="border-b border-line text-left"><th className="py-1.5 font-medium">#</th><th className="py-1.5 font-medium">Port / service</th><th className="py-1.5 font-medium">Action</th><th className="py-1.5 font-medium">From</th><th /></tr></thead>
            <tbody>
              {fw.rules.map((r) => (
                <tr key={r.num} className="border-b border-line/50 last:border-0">
                  <td className="py-1.5 text-xs text-muted">{r.num}</td>
                  <td className="py-1.5 font-mono text-xs">{r.to}</td>
                  <td className={`py-1.5 text-xs font-medium ${r.action === 'ALLOW' ? 'text-ok' : r.action === 'LIMIT' ? 'text-warn' : 'text-bad'}`}>{r.action} {r.direction}</td>
                  <td className="py-1.5 font-mono text-xs text-muted">{r.from}</td>
                  <td className="py-1.5 text-right"><Button size="icon" variant="ghost" icon={Trash2} loading={busy === `del-${r.num}`} onClick={() => call(`del-${r.num}`, () => api.del(`${base}/firewall/rule/${r.num}`), 'Rule deleted')} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="Add a rule" icon={Plus}>
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map(([label, p]) => {
              const port = label === 'SSH' ? String(fw.sshPort) : p.port;
              return (
                <Button key={label} size="sm" disabled={busy === 'add' || ports.some((x) => x.startsWith(`${port}/`) || x === port)} onClick={() => addRule({ action: 'allow', port, proto: p.proto }, `Allow ${label}`)}>
                  Allow {label === 'SSH' ? `SSH (${fw.sshPort})` : label}
                </Button>
              );
            })}
            {fw.apps.filter((a) => /^(Nginx Full|OpenSSH)$/.test(a)).map((a) => (
              <Button key={a} size="sm" disabled={ports.includes(a)} onClick={() => addRule({ action: 'allow', app: a }, `Allow ${a}`)}>Allow {a}</Button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div><label className="label">Action</label>
              <select className="input !w-auto" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
                <option value="allow">Allow</option><option value="deny">Deny</option><option value="limit">Limit (slow down brute force)</option><option value="reject">Reject</option>
              </select></div>
            <div><label className="label">Port or range</label><input className="input !w-32 font-mono" placeholder="3306 or 6000:6100" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} /></div>
            <div><label className="label">Protocol</label>
              <select className="input !w-auto" value={form.proto} onChange={(e) => setForm({ ...form, proto: e.target.value })}>
                <option value="tcp">TCP</option><option value="udp">UDP</option><option value="any">Both</option>
              </select></div>
            <div><label className="label">Only from (optional)</label><input className="input !w-44 font-mono" placeholder="any IP" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></div>
            <Button variant="primary" loading={busy === 'add'} disabled={!form.port} onClick={() => addRule({ ...form, proto: form.proto === 'any' ? undefined : form.proto }, `Rule for ${form.port}`)}>Add rule</Button>
          </div>
          <p className="text-xs text-muted">Tip: to open a database to one machine only (e.g. MySQL 3306), fill in “Only from” with that machine’s IP — never open databases to everyone.</p>
        </div>
      </Card>

      {confirm?.kind === 'enable' && (
        <ConfirmModal title="Turn the firewall on?" confirmText="Turn on" onClose={() => setConfirm(null)}
          onConfirm={() => call('toggle', () => api.post(`${base}/firewall/enable`), 'Firewall is on')}>
          <p>Every incoming port not allowed in the rules will be blocked. <b className="text-fg">SSH (port {fw.sshPort}) is allowed automatically first</b>, so you and this app stay connected.</p>
          {!ports.some((p) => /^(80|443)\b|Nginx/.test(p)) && <p className="text-warn">No rule allows web traffic (80/443) yet — your websites will be unreachable until you add one.</p>}
        </ConfirmModal>
      )}
      {confirm?.kind === 'disable' && (
        <ConfirmModal title="Turn the firewall off?" danger confirmText="Turn off" onClose={() => setConfirm(null)}
          onConfirm={() => call('toggle', () => api.post(`${base}/firewall/disable`), 'Firewall is off')}>
          <p>All ports become reachable from the internet. Your rules are kept and come back when you turn it on again.</p>
        </ConfirmModal>
      )}
      {confirm?.kind === 'ssh-rule' && (
        <ConfirmModal title="Delete the SSH rule?" danger confirmText="Delete anyway" onClose={() => setConfirm(null)}
          onConfirm={() => call(`del-${confirm.num}`, () => api.del(`${base}/firewall/rule/${confirm.num}?confirmSsh=1`), 'Rule deleted')}>
          <p>{confirm.message} You may need your hosting provider’s web console to get back in.</p>
        </ConfirmModal>
      )}
    </div>
  );
}

// ---------------- Cron ----------------
const SCHEDULES = [
  ['* * * * *', 'Every minute'], ['*/5 * * * *', 'Every 5 minutes'], ['*/15 * * * *', 'Every 15 minutes'], ['0 * * * *', 'Every hour'],
  ['0 3 * * *', 'Every day at 03:00'], ['0 3 * * 0', 'Every Sunday at 03:00'], ['0 3 1 * *', '1st of the month at 03:00'], ['@reboot', 'When the server starts'],
];

function JobDialog({ job, onClose, onSave }) {
  const [schedule, setSchedule] = useState(job?.schedule || '0 3 * * *');
  const [command, setCommand] = useState(job?.command || '');
  const [desc, setDesc] = useState(job?.desc || '');
  const ok = validSchedule(schedule) && command.trim();
  return (
    <Modal title={job ? 'Edit cron job' : 'New cron job'} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!ok} onClick={() => onSave({ schedule: schedule.trim(), command: command.trim(), desc: desc.trim() })}>Save</Button></>}>
      <div className="space-y-3">
        <div><label className="label">What it does (optional note)</label><input className="input" placeholder="Nightly database backup" value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
        <div>
          <label className="label">When</label>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {SCHEDULES.map(([s, label]) => (
              <button key={s} type="button" onClick={() => setSchedule(s)} className={`rounded-md border px-2 py-1 text-xs ${schedule === s ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-panel-2'}`}>{label}</button>
            ))}
          </div>
          <input className="input font-mono" value={schedule} onChange={(e) => setSchedule(e.target.value)} />
          <p className={`mt-1 text-xs ${validSchedule(schedule) ? 'text-muted' : 'text-bad'}`}>{validSchedule(schedule) ? describe(schedule) : 'Use 5 fields: minute hour day month weekday (e.g. 30 2 * * *)'}</p>
        </div>
        <div><label className="label">Command</label><textarea className="input h-20 font-mono text-xs" placeholder="cd /var/www/app && php artisan backup:run >> /dev/null 2>&1" value={command} onChange={(e) => setCommand(e.target.value)} spellCheck={false} /></div>
        <p className="text-xs text-muted">Cron runs with a minimal PATH — use full paths if a command isn’t found (e.g. <code>/usr/bin/php</code>).</p>
      </div>
    </Modal>
  );
}

function CronTab({ server, base }) {
  const [data, setData] = useState(null);
  const [user, setUser] = useState(null);
  const [entries, setEntries] = useState([]);
  const [raw, setRaw] = useState('');
  const [rawMode, setRawMode] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);

  const load = useCallback(async (u) => {
    try {
      const d = await api.get(`${base}/cron${u ? `?user=${encodeURIComponent(u)}` : ''}`);
      setData(d);
      setUser(d.user);
      setEntries(parseCron(d.raw));
      setRaw(d.raw);
      setDirty(false);
    } catch (e) {
      toast.error(e.message);
    }
  }, [base]);
  useEffect(() => { load(); }, [load]);

  const update = (next) => { setEntries(next); setRaw(serializeCron(next)); setDirty(true); };
  async function save() {
    setSaving(true);
    try {
      await api.put(`${base}/cron`, { user, raw: rawMode ? raw : serializeCron(entries) });
      toast.success('Cron jobs saved');
      await load(user);
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  }

  if (!data) return <div className="p-6"><Loader2 className="size-5 animate-spin text-muted" /></div>;
  const jobs = entries.filter((e) => e.kind === 'job');

  return (
    <div className="space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted">Jobs of user</span>
        <select className="input !w-auto font-mono" value={user} onChange={(e) => { if (!dirty || window.confirm('Discard unsaved changes?')) load(e.target.value); }}>
          {data.users.map((u) => <option key={u} value={u}>{u}{u === data.me ? ' (you)' : ''}</option>)}
        </select>
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" className="accent-[var(--accent)]" checked={rawMode} onChange={(e) => { if (!e.target.checked) setEntries(parseCron(raw)); setRawMode(e.target.checked); }} /> Edit as text</label>
        {!rawMode && <Button icon={Plus} onClick={() => setEditing({})}>Add job</Button>}
        <Button variant="primary" loading={saving} disabled={!dirty} onClick={save}>Save changes</Button>
      </div>

      {rawMode ? (
        <textarea className="input h-80 font-mono text-xs" value={raw} onChange={(e) => { setRaw(e.target.value); setDirty(true); }} spellCheck={false} />
      ) : jobs.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted">No cron jobs for {user}.</p>
      ) : (
        <div className="space-y-2">
          {jobs.map((j) => (
            <div key={j.id} className={`flex items-start gap-3 rounded-lg border border-line px-3 py-2.5 ${j.enabled ? '' : 'opacity-55'}`}>
              <button
                onClick={() => update(entries.map((e) => (e === j ? { ...e, enabled: !e.enabled } : e)))}
                className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition ${j.enabled ? 'bg-ok' : 'bg-line'}`} title={j.enabled ? 'On — click to pause' : 'Paused — click to turn on'}>
                <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-all ${j.enabled ? 'left-[18px]' : 'left-0.5'}`} />
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">
                  <CalendarClock className="size-3.5 text-muted" />
                  <span className="font-medium">{describe(j.schedule)}</span>
                  {j.desc && <span className="truncate text-muted">— {j.desc}</span>}
                </div>
                <div className="mt-0.5 truncate font-mono text-xs text-muted" title={`${j.schedule} ${j.command}`}>{j.command}</div>
              </div>
              <Button size="icon" variant="ghost" icon={Pencil} onClick={() => setEditing(j)} />
              <Button size="icon" variant="ghost" icon={Trash2} onClick={() => update(entries.filter((e) => e !== j))} />
            </div>
          ))}
        </div>
      )}
      {dirty && <p className="text-xs text-warn">Unsaved changes — click “Save changes”. Cron checks the file and refuses it if something is invalid.</p>}

      {editing && (
        <JobDialog job={editing.schedule ? editing : null} onClose={() => setEditing(null)} onSave={(v) => {
          if (editing.schedule) update(entries.map((e) => (e === editing ? { ...e, ...v } : e)));
          else update([...entries, { kind: 'job', id: `new-${Date.now()}`, enabled: true, ...v }]);
          setEditing(null);
        }} />
      )}
    </div>
  );
}

// ---------------- main ----------------
export default function MaintenancePanel({ server, active }) {
  const base = `/api/servers/${server.id}/maint`;
  const [overview, setOverview] = useState(null);
  const [tab, setTab] = useState('updates');
  const [task, setTask] = useState(null); // { title, stepsUrl, after }
  const [reboot, setReboot] = useState(null); // null | 'confirm' | 'waiting' | text
  const connected = server.status === 'connected';

  const loadOverview = useCallback(() => api.get(`${base}/overview`).then(setOverview).catch((e) => toast.error(e.message)), [base]);
  useEffect(() => {
    if (active && connected && !overview) loadOverview();
  }, [active, connected, overview, loadOverview]);

  async function doReboot() {
    await api.post(`${base}/reboot`);
    setReboot('Restarting… waiting for the server to go down');
    const sid = server.id;
    await new Promise((r) => setTimeout(r, 8000));
    await api.post(`/api/servers/${sid}/disconnect`).catch(() => {});
    const started = Date.now();
    while (Date.now() - started < 5 * 60 * 1000) {
      await new Promise((r) => setTimeout(r, 6000));
      setReboot(`Waiting for the server to come back… (${Math.round((Date.now() - started) / 1000)}s)`);
      try {
        await api.post(`/api/servers/${sid}/connect`);
        setReboot(null);
        setOverview(null);
        toast.success('Server is back online');
        return;
      } catch { /* not up yet */ }
    }
    setReboot(null);
    toast.error('The server hasn’t come back after 5 minutes. Check your hosting provider’s console.');
  }

  if (!overview) return <div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted" /></div>;

  const tabs = [['updates', 'Updates', ArrowUpCircle], ['software', 'Install software', Wrench], ['firewall', 'Firewall', Flame], ['cron', 'Cron jobs', CalendarClock], ['power', 'Restart', Power]];
  const runSteps = (title, stepsUrl, after) => setTask({ title, stepsUrl, after });

  return (
    <div className="flex h-full flex-col">
      <nav className="flex gap-1 border-b border-line bg-panel px-3">
        {tabs.map(([id, label, Icon]) => (
          <button key={id} onClick={() => setTab(id)} className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${tab === id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}>
            <Icon className="size-3.5" /> {label}
            {id === 'updates' && overview.rebootRequired && <span className="size-1.5 rounded-full bg-warn" />}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'updates' && <UpdatesTab server={server} base={base} overview={overview} reloadOverview={loadOverview} onReboot={() => setReboot('confirm')}
          runTask={(title, action, after) => runSteps(title, `${base}/update-steps?action=${action}`, after)} />}
        {tab === 'software' && <SoftwareTab server={server} base={base} onInstall={(item, version, after) => runSteps(`Install ${item.name}${version ? ` ${version}` : ''}`, `${base}/install-steps?id=${item.id}${version ? `&version=${version}` : ''}`, after)} />}
        {tab === 'firewall' && <FirewallTab server={server} base={base} onInstallUfw={(after) => runSteps('Install UFW', `${base}/install-steps?id=ufw`, after)} />}
        {tab === 'cron' && <CronTab server={server} base={base} />}
        {tab === 'power' && (
          <div className="p-5">
            <Card title="Restart the server" icon={Power}>
              <p className="pt-1 text-sm text-muted">Reboots the whole VPS. Your sites are offline for about a minute. Apps managed by PM2 (with “start on boot”), Supervisor and systemd come back on their own. This app reconnects automatically.</p>
              <p className="mt-1 text-xs text-muted">Up for {duration(overview.uptime)}.</p>
              {overview.canRoot ? <Button className="mt-3" variant="danger" icon={Power} onClick={() => setReboot('confirm')}>Restart now…</Button> : <p className="mt-2 text-sm text-warn">Needs root.</p>}
            </Card>
          </div>
        )}
      </div>

      {task && <TaskModal server={server} title={task.title} stepsUrl={task.stepsUrl} onClose={() => setTask(null)} onDone={() => task.after?.()} />}
      {reboot === 'confirm' && (
        <ConfirmModal title={`Restart ${server.name}?`} danger confirmText="Restart now" onClose={() => setReboot(null)} onConfirm={async () => { setTimeout(doReboot); }}>
          <p>All sites and apps on this server go offline for about a minute while it restarts.</p>
        </ConfirmModal>
      )}
      {reboot && reboot !== 'confirm' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="flex items-center gap-3 rounded-2xl border border-line bg-panel px-6 py-5 text-sm shadow-2xl"><Loader2 className="size-5 animate-spin text-accent" /> {reboot}</div>
        </div>
      )}
    </div>
  );
}
