import { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Database, FileText, Globe, Loader2, RefreshCw, ScrollText, Server, ShieldAlert, Terminal, Cpu } from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button } from '../ui.jsx';
import LogViewer from './LogViewer.jsx';

const GROUPS = [
  ['Web server', Globe, /\/(nginx|apache2|httpd|caddy)\//],
  ['Apps (PM2)', Cpu, /\/\.pm2\//],
  ['PHP', FileText, /\/php/],
  ['Database & cache', Database, /\/(mysql|mariadb|postgresql|redis|mongodb)\//],
  ['Security', ShieldAlert, /(auth\.log|secure|ufw\.log|fail2ban\.log)$/],
  ['System', Server, /./],
];

function groupFiles(files) {
  const out = GROUPS.map(([name, icon]) => ({ name, icon, files: [] }));
  for (const f of files) {
    const i = GROUPS.findIndex(([, , re]) => re.test(f.path));
    out[i].files.push(f);
  }
  return out.filter((g) => g.files.length);
}

export default function LogsPanel({ server, active }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [source, setSource] = useState(null);
  const [custom, setCustom] = useState('');
  const connected = server.status === 'connected';

  const load = useCallback(async () => {
    try {
      const d = await api.get(`/api/servers/${server.id}/logs/sources`);
      setData(d);
      setError('');
      setSource((s) => s || (d.journal ? { type: 'journal' } : d.files[0] ? { type: 'file', path: d.files[0].path } : null));
    } catch (err) {
      setError(err.message);
    }
  }, [server.id]);

  useEffect(() => {
    if (active && connected && !data) load();
  }, [active, connected, data, load]);

  const groups = useMemo(() => groupFiles(data?.files || []), [data]);
  const isSel = (s) => source && source.type === s.type && source.path === s.path && source.unit === s.unit;

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted">
        {error ? <div className="text-center"><p className="mb-3">{error}</p><Button icon={RefreshCw} onClick={load}>Try again</Button></div> : <Loader2 className="size-5 animate-spin" />}
      </div>
    );
  }

  const item = (key, label, sub, src, Icon) => (
    <button
      key={key}
      onClick={() => active && setSource(src)}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${isSel(src) ? 'bg-accent/10 text-fg' : 'text-fg/90 hover:bg-panel-2'}`}
      title={src.path || label}
    >
      <Icon className="size-3.5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {sub && <span className="shrink-0 text-[11px] text-muted">{sub}</span>}
    </button>
  );

  const title = source?.type === 'journal' ? 'System journal (journalctl)' : source?.path;

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex items-center justify-between px-3 pt-3 pb-1">
          <span className="text-xs font-semibold tracking-wide text-muted uppercase">Log sources</span>
          <Button size="icon" variant="ghost" icon={RefreshCw} onClick={load} title="Rescan" />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3">
          {data.journal && (
            <div>
              {item('journal', 'System journal', 'all services', { type: 'journal' }, BookOpen)}
            </div>
          )}
          {groups.map((g) => (
            <div key={g.name}>
              <div className="flex items-center gap-1.5 px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                <g.icon className="size-3" /> {g.name}
              </div>
              {g.files.map((f) => item(f.path, f.path.split('/').slice(-2).join('/'), bytes(f.size), { type: 'file', path: f.path }, ScrollText))}
            </div>
          ))}
          {!data.root && (
            <p className="flex gap-2 rounded-lg bg-warn/10 px-2.5 py-2 text-xs text-warn">
              <ShieldAlert className="size-3.5 shrink-0" /> Some logs need root. Add your sudo password in the server settings to see them all.
            </p>
          )}
        </div>
        <form
          className="border-t border-line p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (custom.trim().startsWith('/')) setSource({ type: 'file', path: custom.trim() });
          }}
        >
          <label className="label">Open any log file</label>
          <div className="flex gap-1.5">
            <input className="input !py-1.5 font-mono text-xs" placeholder="/var/www/app/storage/logs/laravel.log" value={custom} onChange={(e) => setCustom(e.target.value)} />
            <Button size="sm" type="submit" icon={Terminal} disabled={!custom.trim().startsWith('/')} />
          </div>
        </form>
      </aside>
      <div className="min-w-0 flex-1 p-3">
        {source && active ? (
          <LogViewer
            key={JSON.stringify(source)}
            serverId={server.id}
            source={source}
            title={title}
            downloadUrl={source.type === 'file' ? `/api/servers/${server.id}/logs/download?path=${encodeURIComponent(source.path)}` : null}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted">{source ? '' : 'No logs found. Type a path on the left.'}</div>
        )}
      </div>
    </div>
  );
}
