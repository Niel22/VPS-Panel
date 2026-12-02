import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleSlash, Feather, GitBranch, Hexagon, Loader2, RefreshCw, Rocket, X, XCircle } from 'lucide-react';
import { api } from '../../lib/api.js';
import { ago } from '../../lib/format.js';
import { Badge, Button, EmptyState, tableCls } from '../ui.jsx';
import { toast } from '../dialogs.jsx';
import DeployPanel from '../node/DeployPanel.jsx';
import ConnectRepoWizard from './ConnectRepoWizard.jsx';

const TYPE = { node: ['Node.js', Hexagon], laravel: ['Laravel', Feather] };

function deployProps(server, app) {
  const base = `/api/servers/${server.id}`;
  return app.kind === 'node'
    ? { getUrl: `${base}/node/deploy-config?app=${encodeURIComponent(app.key)}&cwd=${encodeURIComponent(app.cwd)}`, putUrl: `${base}/node/deploy-config`, putExtra: { app: app.key } }
    : { getUrl: `${base}/laravel/deploy-config?path=${encodeURIComponent(app.key)}`, putUrl: `${base}/laravel/deploy-config`, putExtra: { path: app.key } };
}

// Every app on this server in one place: what's live, what's waiting, deploy.
export default function DeploymentsPanel({ server, active, onSection, onConnected }) {
  const [apps, setApps] = useState(null);
  const [updates, setUpdates] = useState({}); // key -> { incoming, upToDate, isRepo, fetchError }
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState(null);
  const [wizard, setWizard] = useState(false);
  const connected = server.status === 'connected';
  const base = `/api/servers/${server.id}`;

  const load = useCallback(() => api.get(`${base}/deploy/apps`).then(setApps).catch((e) => { toast.error(e.message); setApps([]); }), [base]);
  useEffect(() => {
    if (active && connected) load();
  }, [active, connected, load]);

  async function checkAll() {
    setChecking(true);
    for (const a of apps.filter((x) => x.git)) {
      try {
        const r = await api.post(`${base}/deploy/check`, { cwd: a.cwd, runAs: a.runAs || undefined });
        setUpdates((u) => ({ ...u, [`${a.kind}:${a.key}`]: r }));
      } catch (e) {
        setUpdates((u) => ({ ...u, [`${a.kind}:${a.key}`]: { error: e.message } }));
      }
    }
    setChecking(false);
  }

  if (!apps) return <div className="flex h-full items-center justify-center"><Loader2 className="size-5 animate-spin text-muted" /></div>;
  const current = apps.find((a) => `${a.kind}:${a.key}` === selected);

  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-line bg-panel px-4 py-2.5">
          <span className="text-[13px] text-muted">{apps.length} app{apps.length === 1 ? '' : 's'} on this server</span>
          <span className="flex-1" />
          {apps.some((a) => a.git) && <Button size="sm" icon={RefreshCw} loading={checking} onClick={checkAll}>Check all for updates</Button>}
          <Button size="sm" variant="primary" icon={GitBranch} onClick={() => setWizard(true)}>Connect a Git repo</Button>
        </div>

        {apps.length === 0 ? (
          <EmptyState icon={Rocket} title="Nothing to deploy yet" className="flex-1"
            action={<Button variant="primary" icon={GitBranch} onClick={() => setWizard(true)}>Connect a Git repo</Button>}>
            Connect a repository to clone your code onto this server, then start it as a Node.js app or a Laravel project. Apps you already run with PM2 and your Laravel projects appear here automatically.
          </EmptyState>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className={tableCls.table}>
              <thead className={tableCls.thead}>
                <tr>
                  <th className={tableCls.th}>App</th>
                  {!current && <th className={tableCls.th}>Live version</th>}
                  <th className={`${tableCls.th} w-44`}>Updates</th>
                  {!current && <th className={`${tableCls.th} w-44`}>Last deploy</th>}
                  <th className={`${tableCls.th} w-28`} />
                </tr>
              </thead>
              <tbody>
                {apps.map((a) => {
                  const k = `${a.kind}:${a.key}`;
                  const [label, Icon] = TYPE[a.kind];
                  const u = updates[k];
                  const last = a.lastDeploy;
                  return (
                    <tr key={k} onClick={() => setSelected(k)} className={`${tableCls.tr} cursor-pointer ${selected === k ? '!bg-accent/8' : ''}`}>
                      <td className={`${tableCls.td} max-w-0`}>
                        <div className="flex items-center gap-2.5">
                          <Icon className="size-4 shrink-0 text-muted" />
                          <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate font-medium">{a.name}</span><Badge>{label}</Badge></div>
                            <div className="truncate font-mono text-[11.5px] text-faint">{current && a.git ? `${a.git.branch || 'pinned'} · ${a.git.short} · ${a.git.subject}` : a.cwd}</div>
                          </div>
                        </div>
                      </td>
                      {!current && <td className={`${tableCls.td} max-w-0`}>
                        {a.git ? (
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[12px]">
                              {a.git.branch ? <Badge mono>{a.git.branch}</Badge> : <Badge tone="warn">pinned</Badge>}
                              <code className="!bg-transparent !p-0 text-muted">{a.git.short}</code>
                            </div>
                            <div className="truncate text-[12px] text-muted">{a.git.subject} · {a.git.ago}</div>
                          </div>
                        ) : <span className="text-[12px] text-faint">Not a Git repo</span>}
                      </td>}
                      <td className={tableCls.td}>
                        {!a.git ? <span className="text-faint">—</span>
                          : !u ? <span className="text-[12px] text-faint">Not checked</span>
                            : u.error || u.fetchError ? <Badge tone="warn">Couldn’t check</Badge>
                              : u.upToDate ? <Badge tone="ok" icon={CheckCircle2}>Up to date</Badge>
                                : <Badge tone="accent" icon={Rocket}>{u.incoming} new commit{u.incoming === 1 ? '' : 's'}</Badge>}
                      </td>
                      {!current && <td className={tableCls.td}>
                        {last ? (
                          <span className={`flex items-center gap-1.5 text-[12px] ${last.ok ? 'text-muted' : 'text-bad'}`}>
                            {last.ok ? <CheckCircle2 className="size-3.5 text-ok" /> : last.cancelled ? <CircleSlash className="size-3.5 text-warn" /> : <XCircle className="size-3.5" />}
                            {ago(last.at)}
                          </span>
                        ) : <span className="text-[12px] text-faint">Never</span>}
                      </td>}
                      <td className={`${tableCls.td} text-right`}>
                        <Button size="sm" variant={u?.incoming ? 'primary' : 'secondary'} icon={Rocket} onClick={(e) => { e.stopPropagation(); setSelected(k); }}>Deploy</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {current && (
        <div className="flex w-[46%] max-w-[720px] min-w-[460px] flex-col border-l border-line bg-panel">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
            {(() => { const Icon = TYPE[current.kind][1]; return <Icon className="size-4 text-muted" />; })()}
            <span className="shrink-0 font-semibold">{current.name}</span>
            <span className="min-w-0 truncate font-mono text-[11.5px] text-faint" title={current.cwd}>{current.cwd}</span>
            <span className="flex-1" />
            <Button size="icon" variant="ghost" icon={X} onClick={() => setSelected(null)} />
          </div>
          <div className="min-h-0 flex-1">
            <DeployPanel key={`${current.kind}:${current.key}`} server={server} name={current.name} record={{ kind: current.kind, key: current.key }} {...deployProps(server, current)}
              onDeployed={() => {
                setUpdates((u) => { const n = { ...u }; delete n[`${current.kind}:${current.key}`]; return n; });
                load();
              }} />
          </div>
        </div>
      )}

      {wizard && (
        <ConnectRepoWizard server={server} onClose={() => setWizard(false)} onDone={async (r) => {
          setWizard(false);
          await onConnected(r);
          load();
        }} />
      )}
    </div>
  );
}
