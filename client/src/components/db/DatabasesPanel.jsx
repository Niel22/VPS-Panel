import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive, Copy, Database, Download, KeyRound, Loader2, Play, Plus, RefreshCw, RotateCcw, Search, Shield, Table2, Trash2,
  Upload, UserPlus, Users, X,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button, Card, EmptyState, ErrorNote, Modal } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';
import { download } from '../files/fileUtils.js';

const genPassword = (n = 20) => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  return [...a].map((x) => chars[x % chars.length]).join('');
};
const copy = (text, what = 'Copied') => navigator.clipboard?.writeText(text).then(() => toast.success(what));
const fmtDate = (s) => new Date(s * 1000).toLocaleString();

// ---------- MySQL admin login ----------
function LoginCard({ base, engine, onDone }) {
  const [user, setUser] = useState(engine.savedLogin || 'root');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(engine.error || '');
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.put(`${base}/mysql/login`, { user, password: pw });
      toast.success('MySQL login saved');
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <form onSubmit={save} className="space-y-3 pt-4">
          <div className="text-base font-semibold">{engine.flavor} admin login</div>
          <p className="text-sm text-muted">This server’s {engine.flavor} needs a password for admin access (root login through the system account didn’t work). It’s stored encrypted on this computer, like your server passwords.</p>
          <div><label className="label">User</label><input className="input font-mono" value={user} onChange={(e) => setUser(e.target.value)} /></div>
          <div><label className="label">Password</label><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus /></div>
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" type="submit" loading={busy} className="w-full justify-center">Connect</Button>
        </form>
      </Card>
    </div>
  );
}

// ---------- create database ----------
function NewDatabaseModal({ base, engine, onClose, onCreated }) {
  const isMy = engine.engine === 'mysql';
  const [name, setName] = useState('');
  const [withUser, setWithUser] = useState(true);
  const [userName, setUserName] = useState('');
  const [userTouched, setUserTouched] = useState(false);
  const [pw, setPw] = useState(genPassword);
  const [host, setHost] = useState('localhost');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const user = userTouched ? userName : name ? `${name}_user`.slice(0, 32) : '';

  async function create() {
    setBusy(true);
    setError('');
    try {
      await api.post(`${base}/${engine.engine}/databases`, { name, user: withUser ? { name: user, password: pw, host, create: true } : null });
      setDone({ name, user: withUser ? user : null, pw, host });
      onCreated();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    const port = isMy ? 3306 : 5432;
    const env = [
      `DB_CONNECTION=${isMy ? 'mysql' : 'pgsql'}`, 'DB_HOST=127.0.0.1', `DB_PORT=${port}`,
      `DB_DATABASE=${done.name}`, ...(done.user ? [`DB_USERNAME=${done.user}`, `DB_PASSWORD=${done.pw}`] : []),
    ].join('\n');
    const url = done.user ? `${isMy ? 'mysql' : 'postgresql'}://${done.user}:${encodeURIComponent(done.pw)}@127.0.0.1:${port}/${done.name}` : null;
    return (
      <Modal title={`${done.name} is ready`} onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <div className="space-y-4 text-sm">
          {done.user && <p className="rounded-lg bg-warn/10 px-3 py-2 text-warn">Copy the password now — it isn’t stored anywhere and can’t be shown again (you can set a new one later).</p>}
          <div>
            <div className="mb-1 flex items-center justify-between"><span className="label !mb-0">Laravel .env</span><Button size="sm" variant="ghost" icon={Copy} onClick={() => copy(env, '.env lines copied')}>Copy</Button></div>
            <pre className="rounded-lg bg-panel-2 p-3 font-mono text-xs">{env}</pre>
          </div>
          {url && (
            <div>
              <div className="mb-1 flex items-center justify-between"><span className="label !mb-0">Connection URL (Node, Prisma…)</span><Button size="sm" variant="ghost" icon={Copy} onClick={() => copy(url, 'URL copied')}>Copy</Button></div>
              <pre className="overflow-x-auto rounded-lg bg-panel-2 p-3 font-mono text-xs">{url}</pre>
            </div>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`New ${engine.flavor} database`} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!name || (withUser && (!user || pw.length < 8))} onClick={create}>Create</Button></>}>
      <div className="space-y-4">
        <div>
          <label className="label">Database name</label>
          <input className="input font-mono" placeholder="shop" value={name} onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))} autoFocus />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={withUser} onChange={(e) => setWithUser(e.target.checked)} />
          Create a user for it {isMy ? 'with full access to this database only' : '(owner of the database)'} — recommended
        </label>
        {withUser && (
          <div className="space-y-3 rounded-lg border border-line p-3">
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label">User name</label><input className="input font-mono" value={user} onChange={(e) => { setUserTouched(true); setUserName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_')); }} /></div>
              {isMy && (
                <div>
                  <label className="label">Can connect from</label>
                  <select className="input" value={['localhost', '%'].includes(host) ? host : 'custom'} onChange={(e) => setHost(e.target.value === 'custom' ? '' : e.target.value)}>
                    <option value="localhost">This server only (recommended)</option>
                    <option value="%">Anywhere (remote access)</option>
                    <option value="custom">A specific IP…</option>
                  </select>
                  {!['localhost', '%'].includes(host) && <input className="input mt-1.5 font-mono" placeholder="203.0.113.5" value={host} onChange={(e) => setHost(e.target.value)} />}
                </div>
              )}
            </div>
            <div>
              <label className="label">Password</label>
              <div className="flex gap-1.5">
                <input className="input font-mono" value={pw} onChange={(e) => setPw(e.target.value)} />
                <Button size="icon" variant="ghost" icon={RefreshCw} onClick={() => setPw(genPassword())} title="Generate another" />
                <Button size="icon" variant="ghost" icon={Copy} onClick={() => copy(pw, 'Password copied')} title="Copy" />
              </div>
            </div>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

// ---------- browse & SQL ----------
function BrowseTab({ base, engine, databases, initialDb }) {
  const [db, setDb] = useState(initialDb || databases.find((d) => !d.system)?.name || databases[0]?.name || '');
  const [tables, setTables] = useState(null);
  const [filter, setFilter] = useState('');
  const [sql, setSql] = useState('');
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const isMy = engine.engine === 'mysql';

  useEffect(() => {
    if (!db) return;
    setTables(null);
    api.get(`${base}/${engine.engine}/tables?db=${encodeURIComponent(db)}`).then(setTables).catch((e) => setError(e.message));
  }, [base, engine.engine, db]);

  async function runSql(text = sql) {
    if (!text.trim()) return;
    setRunning(true);
    setError('');
    try {
      setResult(await api.post(`${base}/${engine.engine}/query`, { db, sql: text }));
    } catch (e) {
      setError(e.message);
      setResult(null);
    } finally {
      setRunning(false);
    }
  }
  const quote = (t) => (isMy ? `\`${t}\`` : t.split('.').map((p) => `"${p}"`).join('.'));
  const shown = (tables || []).filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="flex h-full min-h-0">
      <div className="flex w-64 shrink-0 flex-col border-r border-line">
        <div className="space-y-2 p-3">
          <select className="input font-mono" value={db} onChange={(e) => setDb(e.target.value)}>
            {databases.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
          </select>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
            <input className="input !py-1.5 pl-8 text-xs" placeholder="Filter tables" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {tables === null ? <Loader2 className="m-2 size-4 animate-spin text-muted" /> : shown.map((t) => (
            <button key={t.name} onClick={() => { const q = `SELECT * FROM ${quote(t.name)} LIMIT 100`; setSql(q); runSql(q); }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-panel-2">
              <Table2 className="size-3.5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{t.name}</span>
              <span className="text-[11px] text-muted tabular-nums">{t.rows.toLocaleString()}</span>
            </button>
          ))}
          {tables?.length === 0 && <p className="px-2 text-xs text-muted">No tables.</p>}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <textarea
          className="input h-28 resize-y font-mono text-xs"
          placeholder={`SQL for ${db} — Ctrl+Enter to run`}
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runSql(); } }}
          spellCheck={false}
        />
        <div className="flex items-center gap-2 text-xs text-muted">
          <Button size="sm" variant="primary" icon={Play} loading={running} onClick={() => runSql()}>Run</Button>
          <span>Runs directly on the database as the admin user — UPDATE/DELETE take effect immediately. Results show up to 500 rows.</span>
        </div>
        <ErrorNote>{error}</ErrorNote>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-line">
          {result && (result.columns.length ? (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-panel-2">
                <tr>{result.columns.map((c, i) => <th key={i} className="border-b border-line px-2 py-1.5 text-left font-semibold whitespace-nowrap">{c}</th>)}</tr>
              </thead>
              <tbody className="font-mono">
                {result.rows.map((r, i) => (
                  <tr key={i} className="border-b border-line/50 hover:bg-panel-2/50">
                    {r.map((v, j) => <td key={j} className="max-w-[320px] truncate px-2 py-1 whitespace-nowrap" title={v ?? 'NULL'}>{v === null ? <span className="text-muted italic">NULL</span> : v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <div className="p-3 text-sm text-muted">{result.message}</div>)}
          {!result && !error && <div className="p-3 text-sm text-muted">Click a table to preview it, or write a query.</div>}
        </div>
        {result?.columns.length > 0 && <div className="text-xs text-muted">{result.rows.length} row{result.rows.length === 1 ? '' : 's'}{result.truncated ? ' (more not shown)' : ''} · {result.ms} ms</div>}
      </div>
    </div>
  );
}

// ---------- main ----------
export default function DatabasesPanel({ server, active }) {
  const base = `/api/servers/${server.id}/db`;
  const [info, setInfo] = useState(null);
  const [engineId, setEngineId] = useState(null);
  const [view, setView] = useState('databases');
  const [databases, setDatabases] = useState(null);
  const [users, setUsers] = useState(null);
  const [backups, setBackups] = useState(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState('');
  const [showSystem, setShowSystem] = useState(false);
  const [browseDb, setBrowseDb] = useState(null);
  const [upload, setUpload] = useState(null);
  const fileInput = useRef(null);
  const connected = server.status === 'connected';

  const loadInfo = useCallback(async () => {
    try {
      const d = await api.get(base);
      setInfo(d);
      setEngineId((e) => e || d.engines[0]?.engine || null);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [base]);

  const engine = info?.engines.find((e) => e.engine === engineId);
  const ready = engine && (engine.access === 'socket' || engine.access === 'creds' || engine.access === 'root');

  const loadData = useCallback(async () => {
    if (!engine || !ready) return;
    const e = engine.engine;
    await Promise.all([
      api.get(`${base}/${e}/databases`).then(setDatabases).catch((x) => setError(x.message)),
      api.get(`${base}/${e}/users`).then(setUsers).catch(() => setUsers([])),
      api.get(`${base}/backups`).then((r) => setBackups(r)).catch(() => setBackups({ dir: '', backups: [] })),
    ]);
  }, [base, engine, ready]);

  useEffect(() => {
    if (active && connected && !info) loadInfo();
  }, [active, connected, info, loadInfo]);
  useEffect(() => {
    setDatabases(null);
    setUsers(null);
    loadData();
  }, [loadData]);

  async function act(key, fn, ok) {
    setBusy(key);
    try {
      const r = await fn();
      if (ok) toast.success(typeof ok === 'function' ? ok(r) : ok);
      await loadData();
      return r;
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy('');
    }
  }

  const visibleDbs = useMemo(() => (databases || []).filter((d) => showSystem || !d.system), [databases, showSystem]);
  const accessFor = (db) => (users || []).filter((u) => u.databases.includes(db)).map((u) => (u.host ? `${u.name}@${u.host}` : u.name));

  function uploadSql(file) {
    if (!file) return;
    setUpload({ name: file.name, progress: 0 });
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${base}/upload?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && setUpload({ name: file.name, progress: e.loaded / e.total });
    xhr.onload = () => {
      setUpload(null);
      let d = {};
      try { d = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status < 300) {
        toast.success(`${file.name} uploaded — choose “Restore into…” on it`);
        loadData();
      } else toast.error(d.error || 'Upload failed');
    };
    xhr.onerror = () => { setUpload(null); toast.error('Upload failed'); };
    xhr.send(file);
  }

  if (!info) {
    return <div className="flex h-full items-center justify-center p-6 text-sm text-muted">{error ? <div className="text-center"><p className="mb-3">{error}</p><Button icon={RefreshCw} onClick={loadInfo}>Try again</Button></div> : <Loader2 className="size-5 animate-spin" />}</div>;
  }
  if (!info.engines.length) {
    return (
      <EmptyState icon={Database} title="No database server found" className="h-full" action={<Button icon={RefreshCw} onClick={loadInfo}>Check again</Button>}>
        Neither MySQL/MariaDB nor PostgreSQL is installed. Install one from Maintenance → Install software.
      </EmptyState>
    );
  }

  const views = [['databases', 'Databases', Database], ['users', 'Users', Users], ['browse', 'Browse & SQL', Table2], ['backups', 'Backups', Archive]];

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2">
        {info.engines.map((e) => (
          <button key={e.engine} onClick={() => { setEngineId(e.engine); setBrowseDb(null); }}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs font-medium ${engineId === e.engine ? 'border-accent bg-accent/10' : 'border-line hover:bg-panel-2'}`}>
            <span className={`size-2 rounded-full ${e.active ? 'bg-ok' : 'bg-bad'}`} /> {e.flavor} {e.version}
          </button>
        ))}
        {engine && !engine.active && <span className="text-xs text-bad">not running — start it in the Services tab</span>}
        <span className="flex-1" />
        {ready && (
          <nav className="flex gap-1 rounded-lg border border-line bg-panel-2 p-0.5">
            {views.map(([id, label, Icon]) => (
              <button key={id} onClick={() => setView(id)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${view === id ? 'bg-panel shadow-sm' : 'text-muted hover:text-fg'}`}>
                <Icon className="size-3.5" /> {label}
              </button>
            ))}
          </nav>
        )}
        <Button size="icon" variant="ghost" icon={RefreshCw} onClick={() => { loadInfo(); loadData(); }} title="Refresh" />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {engine?.access === 'needs-creds' && <LoginCard base={base} engine={engine} onDone={loadInfo} />}
        {engine?.access === 'needs-root' && <EmptyState icon={Shield} title="Root access needed" className="h-full">Managing PostgreSQL needs root. Add your sudo password in the server settings.</EmptyState>}
        {engine && !ready && !['needs-creds', 'needs-root'].includes(engine.access) && (
          <EmptyState icon={Database} title={`${engine.flavor} isn’t reachable`} className="h-full" action={<Button icon={RefreshCw} onClick={loadInfo}>Check again</Button>}>
            {engine.error || 'The database client couldn’t connect. Check that the service is running in Services.'}
          </EmptyState>
        )}

        {ready && view === 'databases' && (
          <div className="p-4">
            <div className="mb-3 flex items-center gap-2">
              <Button variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'newdb' })}>New database</Button>
              <label className="ml-2 flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} className="accent-[var(--accent)]" /> Show system databases</label>
            </div>
            {databases === null ? <Loader2 className="size-4 animate-spin text-muted" /> : (
              <table className="w-full text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-line text-left">
                    <th className="py-2 font-medium">Database</th>
                    <th className="w-24 py-2 text-right font-medium">Size</th>
                    {engine.engine === 'mysql' && <th className="w-20 py-2 text-right font-medium">Tables</th>}
                    <th className="py-2 pl-6 font-medium">{engine.engine === 'mysql' ? 'Users with access' : 'Owner'}</th>
                    <th className="w-80 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDbs.map((d) => (
                    <tr key={d.name} className="border-b border-line/50 hover:bg-panel-2/50">
                      <td className="py-2"><span className="font-mono font-medium">{d.name}</span>{d.system && <span className="ml-2 text-[10px] text-muted uppercase">system</span>}</td>
                      <td className="py-2 text-right tabular-nums">{bytes(d.size)}</td>
                      {engine.engine === 'mysql' && <td className="py-2 text-right tabular-nums">{d.tables}</td>}
                      <td className="max-w-0 truncate py-2 pl-6 font-mono text-xs text-muted">{engine.engine === 'mysql' ? accessFor(d.name).join(', ') || '—' : d.owner}</td>
                      <td className="py-2">
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" icon={Table2} onClick={() => { setBrowseDb(d.name); setView('browse'); }}>Browse</Button>
                          <Button size="sm" variant="ghost" icon={Archive} loading={busy === `bk-${d.name}`} onClick={() => act(`bk-${d.name}`, () => api.post(`${base}/${engine.engine}/backup`, { db: d.name }), (r) => `Backup saved (${bytes(r.size)}) — see Backups`)}>Back up</Button>
                          {!d.system && <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDialog({ kind: 'dropdb', db: d.name })} />}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {visibleDbs.length === 0 && databases && <p className="py-8 text-center text-sm text-muted">No databases yet.</p>}
          </div>
        )}

        {ready && view === 'users' && (
          <div className="p-4">
            <div className="mb-3"><Button variant="primary" icon={UserPlus} onClick={() => setDialog({ kind: 'newuser' })}>New user</Button></div>
            {users === null ? <Loader2 className="size-4 animate-spin text-muted" /> : (
              <div className="space-y-2">
                {users.filter((u) => showSystem || !u.system).map((u) => (
                  <div key={`${u.name}@${u.host}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2">
                    <span className="font-mono text-sm font-medium">{u.name}{u.host && <span className="text-muted">@{u.host}</span>}</span>
                    {u.admin && <span className="flex items-center gap-1 rounded bg-warn/15 px-1.5 py-0.5 text-[10px] font-semibold text-warn"><Shield className="size-3" />ADMIN</span>}
                    {u.host === '%' && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-muted">remote access</span>}
                    <span className="flex flex-1 flex-wrap gap-1">
                      {u.databases.map((db) => (
                        <span key={db} className="flex items-center gap-1 rounded-md bg-accent/10 px-1.5 py-0.5 font-mono text-xs text-accent">
                          {db}
                          {engine.engine === 'mysql' && !u.system && <button title="Remove access" onClick={() => act(`rv-${u.name}-${db}`, () => api.post(`${base}/mysql/grant`, { name: u.name, host: u.host, db, revoke: true }), `Removed ${u.name}'s access to ${db}`)}><X className="size-3" /></button>}
                        </span>
                      ))}
                    </span>
                    {!u.system && (
                      <>
                        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setDialog({ kind: 'grant', user: u })}>Give access</Button>
                        <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => setDialog({ kind: 'password', user: u })}>Password</Button>
                        {!['root', 'postgres'].includes(u.name) && <Button size="icon" variant="ghost" icon={Trash2} onClick={() => setDialog({ kind: 'dropuser', user: u })} />}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {ready && view === 'browse' && databases && <BrowseTab key={`${engine.engine}-${browseDb}`} base={base} engine={engine} databases={visibleDbs.length ? visibleDbs : databases} initialDb={browseDb} />}

        {ready && view === 'backups' && (
          <div className="p-4">
            <div className="mb-3 flex items-center gap-2">
              <Button icon={Upload} onClick={() => fileInput.current?.click()} disabled={!!upload}>Upload .sql / .sql.gz</Button>
              <input ref={fileInput} type="file" accept=".sql,.gz" className="hidden" onChange={(e) => { uploadSql(e.target.files?.[0]); e.target.value = ''; }} />
              {upload && <span className="text-xs text-muted">Uploading {upload.name}… {Math.round(upload.progress * 100)}%</span>}
              <span className="flex-1" />
              <span className="font-mono text-xs text-muted">{backups?.dir}</span>
            </div>
            {backups === null ? <Loader2 className="size-4 animate-spin text-muted" /> : backups.backups.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted">No backups yet. Use “Back up” on a database, or upload a .sql file.</p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-line text-left">
                    <th className="py-2 font-medium">File</th><th className="py-2 font-medium">Database</th><th className="py-2 font-medium">Created</th>
                    <th className="py-2 text-right font-medium">Size</th><th className="w-72 py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.backups.map((b) => (
                    <tr key={b.path} className="border-b border-line/50">
                      <td className="max-w-0 truncate py-2 font-mono text-xs">{b.file}</td>
                      <td className="py-2 font-mono text-xs">{b.db || '—'}{b.engine && b.engine !== engine.engine && <span className="ml-1 text-muted">({b.engine})</span>}</td>
                      <td className="py-2 text-xs text-muted">{fmtDate(b.mtime)}</td>
                      <td className="py-2 text-right tabular-nums">{bytes(b.size)}</td>
                      <td className="py-2">
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" icon={Download} onClick={() => download(server.id, [b.path], info.canRoot)}>Download</Button>
                          <Button size="sm" variant="ghost" icon={RotateCcw} disabled={b.engine && b.engine !== engine.engine} onClick={() => setDialog({ kind: 'restore', backup: b })}>Restore into…</Button>
                          <Button size="icon" variant="ghost" icon={Trash2} onClick={() => setDialog({ kind: 'dropbackup', backup: b })} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* dialogs */}
      {dialog?.kind === 'newdb' && <NewDatabaseModal base={base} engine={engine} onClose={() => setDialog(null)} onCreated={loadData} />}
      {dialog?.kind === 'dropdb' && <DropDbDialog db={dialog.db} onClose={() => setDialog(null)} onConfirm={() => act('drop', () => api.del(`${base}/${engine.engine}/databases/${encodeURIComponent(dialog.db)}`), `${dialog.db} deleted`)} />}
      {dialog?.kind === 'newuser' && <UserDialog engine={engine} databases={visibleDbs} onClose={() => setDialog(null)} onSubmit={async (u) => {
        await api.post(`${base}/${engine.engine}/users`, u);
        if (u.db) await api.post(`${base}/${engine.engine}/grant`, { name: u.name, host: u.host, db: u.db });
        toast.success(`User ${u.name} created`);
        loadData();
      }} />}
      {dialog?.kind === 'password' && <UserDialog engine={engine} user={dialog.user} onClose={() => setDialog(null)} onSubmit={async (u) => {
        await api.post(`${base}/${engine.engine}/users/password`, { name: dialog.user.name, host: dialog.user.host, password: u.password });
        toast.success('Password changed — update it in your app’s .env too');
      }} />}
      {dialog?.kind === 'grant' && <GrantDialog user={dialog.user} databases={visibleDbs.filter((d) => !d.system && !dialog.user.databases.includes(d.name))} onClose={() => setDialog(null)}
        onSubmit={(db) => act('grant', () => api.post(`${base}/${engine.engine}/grant`, { name: dialog.user.name, host: dialog.user.host, db }), `${dialog.user.name} can now use ${db}`)} />}
      {dialog?.kind === 'dropuser' && (
        <ConfirmModal title={`Delete user ${dialog.user.name}?`} danger confirmText="Delete user" onClose={() => setDialog(null)}
          onConfirm={() => act('du', () => api.post(`${base}/${engine.engine}/users/delete`, { name: dialog.user.name, host: dialog.user.host }), 'User deleted')}>
          <p>Apps using <b className="text-fg">{dialog.user.name}</b> to connect will stop working. The databases themselves are not deleted.</p>
        </ConfirmModal>
      )}
      {dialog?.kind === 'restore' && <RestoreDialog backup={dialog.backup} databases={(databases || []).filter((d) => !d.system)} onClose={() => setDialog(null)}
        onConfirm={(db) => act('restore', () => api.post(`${base}/${engine.engine}/restore`, { db, path: dialog.backup.path }), `Restored into ${db}`)} />}
      {dialog?.kind === 'dropbackup' && (
        <ConfirmModal title="Delete this backup?" danger confirmText="Delete" onClose={() => setDialog(null)}
          onConfirm={() => act('db', () => api.del(`${base}/backups?path=${encodeURIComponent(dialog.backup.path)}`), 'Backup deleted')}>
          <p className="font-mono text-xs">{dialog.backup.path}</p>
        </ConfirmModal>
      )}
    </div>
  );
}

function DropDbDialog({ db, onClose, onConfirm }) {
  const [typed, setTyped] = useState('');
  return (
    <ConfirmModal title={`Delete database ${db}?`} danger confirmText="Delete forever" onClose={onClose}
      onConfirm={async () => { if (typed !== db) throw new Error('Type the database name to confirm'); await onConfirm(); }}>
      <p>All tables and data in <b className="text-fg">{db}</b> are deleted permanently. Make a backup first if you might need it.</p>
      <input className="input font-mono" placeholder={`type ${db} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} />
    </ConfirmModal>
  );
}

function UserDialog({ engine, user, databases = [], onClose, onSubmit }) {
  const isMy = engine.engine === 'mysql';
  const [name, setName] = useState('');
  const [host, setHost] = useState('localhost');
  const [pw, setPw] = useState(genPassword);
  const [db, setDb] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    setBusy(true);
    setError('');
    try {
      await onSubmit({ name, host: isMy ? host : undefined, password: pw, db: db || undefined });
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={user ? `New password for ${user.name}` : 'New database user'} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={(!user && !name) || pw.length < 8} onClick={go}>{user ? 'Change password' : 'Create user'}</Button></>}>
      <div className="space-y-3">
        {!user && (
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">User name</label><input className="input font-mono" value={name} onChange={(e) => setName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))} autoFocus /></div>
            {isMy && <div><label className="label">Connect from (host)</label><input className="input font-mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="localhost, % or an IP" /></div>}
          </div>
        )}
        <div>
          <label className="label">Password</label>
          <div className="flex gap-1.5">
            <input className="input font-mono" value={pw} onChange={(e) => setPw(e.target.value)} />
            <Button size="icon" variant="ghost" icon={RefreshCw} onClick={() => setPw(genPassword())} />
            <Button size="icon" variant="ghost" icon={Copy} onClick={() => copy(pw, 'Password copied')} />
          </div>
        </div>
        {!user && databases.length > 0 && (
          <div>
            <label className="label">Give full access to (optional)</label>
            <select className="input" value={db} onChange={(e) => setDb(e.target.value)}>
              <option value="">— none —</option>
              {databases.filter((d) => !d.system).map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

function GrantDialog({ user, databases, onClose, onSubmit }) {
  const [db, setDb] = useState(databases[0]?.name || '');
  return (
    <Modal title={`Give ${user.name} access`} onClose={onClose}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!db} onClick={async () => { await onSubmit(db); onClose(); }}>Give full access</Button></>}>
      {databases.length ? (
        <select className="input" value={db} onChange={(e) => setDb(e.target.value)}>
          {databases.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
        </select>
      ) : <p className="text-sm text-muted">This user already has access to every database.</p>}
    </Modal>
  );
}

function RestoreDialog({ backup, databases, onClose, onConfirm }) {
  const [db, setDb] = useState(databases.some((d) => d.name === backup.db) ? backup.db : databases[0]?.name || '');
  return (
    <ConfirmModal title="Restore backup?" danger confirmText="Restore" onClose={onClose} onConfirm={async () => { if (!db) throw new Error('Choose a database'); await onConfirm(db); }}>
      <p>Imports <span className="font-mono text-xs text-fg">{backup.file}</span> into:</p>
      <select className="input font-mono" value={db} onChange={(e) => setDb(e.target.value)}>
        {databases.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
      </select>
      <p>Tables in the backup replace the tables with the same name in <b className="text-fg">{db}</b>. Back up <b className="text-fg">{db}</b> first if you’re not sure. Large backups can take a few minutes.</p>
    </ConfirmModal>
  );
}
