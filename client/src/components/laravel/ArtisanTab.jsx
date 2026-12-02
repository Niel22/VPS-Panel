import { useRef, useState } from 'react';
import { Database, Gauge, ListChecks, Package, Play, Power, Square, Terminal, Trash2, Wrench } from 'lucide-react';
import { Button } from '../ui.jsx';
import { ConfirmModal } from '../dialogs.jsx';
import { TaskOutput, useTask } from '../node/useTask.jsx';

const GROUPS = [
  ['Cache & speed', Gauge, [
    ['optimize', 'Optimize (cache everything)'],
    ['optimize:clear', 'Clear all caches'],
    ['config:cache', 'Cache config'],
    ['config:clear', 'Clear config cache'],
    ['route:cache', 'Cache routes'],
    ['route:clear', 'Clear route cache'],
    ['view:cache', 'Cache views'],
    ['view:clear', 'Clear compiled views'],
    ['cache:clear', 'Clear app cache'],
    ['event:cache', 'Cache events'],
  ]],
  ['Database', Database, [
    ['migrate:status', 'Migration status'],
    ['migrate --force', 'Run migrations'],
    ['migrate:rollback --force', 'Roll back last batch', 'danger'],
    ['db:seed --force', 'Run seeders', 'danger'],
  ]],
  ['Queue', ListChecks, [
    ['queue:restart', 'Restart workers (after deploy)'],
    ['queue:failed', 'List failed jobs'],
    ['queue:retry all', 'Retry all failed jobs'],
    ['queue:flush', 'Delete all failed jobs', 'danger'],
  ]],
  ['App', Wrench, [
    ['about', 'About this app'],
    ['storage:link', 'Link public storage'],
    ['down --retry=60', 'Maintenance mode ON'],
    ['up', 'Maintenance mode OFF'],
    ['schedule:list', 'Scheduled tasks'],
    ['route:list --except-vendor', 'List routes'],
    ['key:generate --force', 'Generate new APP_KEY', 'danger'],
  ]],
];

const COMPOSER = [
  ['composer install --no-dev --optimize-autoloader --no-interaction --ansi', 'composer install (production)'],
  ['composer dump-autoload -o --ansi', 'composer dump-autoload'],
  ['composer update --no-interaction --ansi', 'composer update', 'danger'],
  ['composer outdated --direct --ansi', 'Show outdated packages'],
];

const DANGER_TEXT = {
  'migrate:rollback --force': 'This undoes the last batch of migrations and can delete tables and data.',
  'db:seed --force': 'Seeders insert data into your database. Running them in production can create duplicate or fake records.',
  'queue:flush': 'All failed jobs are deleted permanently and cannot be retried.',
  'key:generate --force': 'A new APP_KEY logs everyone out and makes all previously encrypted data (encrypted columns, cookies) unreadable. Only do this on a new install.',
  'composer update --no-interaction --ansi': 'Updates packages to newer versions than your composer.lock — this can break the app. Usually you run this locally, test, and deploy the new lock file instead.',
};

// Commands that aren't plain artisan arguments are rejected — the Terminal tab is for those.
const SAFE_ARGS = /^[\w:.\-=@/, "']*$/;

export default function ArtisanTab({ server, project, runAs }) {
  const output = useRef(null);
  const task = useTask(server.id, output);
  const [custom, setCustom] = useState('');
  const [last, setLast] = useState('');
  const [confirm, setConfirm] = useState(null);

  function go(command, label) {
    setLast(label || command);
    task.run(project.path, [{ label: label || command, command }], { runAs });
  }
  const artisan = (args, label) => go(`php artisan ${args} --ansi`, label || `php artisan ${args}`);
  const request = (cmd, label, danger, isComposer) => {
    const runIt = () => (isComposer ? go(cmd, label) : artisan(cmd, label));
    if (danger) setConfirm({ label, text: DANGER_TEXT[cmd], run: runIt });
    else runIt();
  };

  const customOk = custom.trim() && SAFE_ARGS.test(custom.trim()) && !/^php\b|^artisan\b/.test(custom.trim());

  return (
    <div className="flex h-full min-h-0">
      <div className="w-[340px] shrink-0 space-y-4 overflow-y-auto border-r border-line p-4">
        {GROUPS.map(([title, Icon, cmds]) => (
          <div key={title}>
            <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Icon className="size-3.5" />{title}</div>
            <div className="flex flex-wrap gap-1.5">
              {cmds.map(([cmd, label, danger]) => (
                <button
                  key={cmd}
                  disabled={task.running}
                  onClick={() => request(cmd, label, danger)}
                  title={`php artisan ${cmd}`}
                  className={`rounded-md border px-2 py-1 text-xs transition disabled:opacity-40 ${danger ? 'border-bad/30 text-bad hover:bg-bad/10' : 'border-line hover:bg-panel-2'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase"><Package className="size-3.5" />Composer</div>
          <div className="flex flex-wrap gap-1.5">
            {COMPOSER.map(([cmd, label, danger]) => (
              <button key={cmd} disabled={task.running} onClick={() => request(cmd, label, danger, true)}
                className={`rounded-md border px-2 py-1 text-xs transition disabled:opacity-40 ${danger ? 'border-bad/30 text-bad hover:bg-bad/10' : 'border-line hover:bg-panel-2'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (customOk && !task.running) artisan(custom.trim());
          }}
        >
          <div className="relative flex-1">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-xs text-muted">php artisan</span>
            <input className="input pl-[88px] font-mono text-sm" placeholder="make:model Order -m   ·   tinker is not supported here" value={custom} onChange={(e) => setCustom(e.target.value)} />
          </div>
          {task.running ? (
            <Button variant="danger" icon={Square} onClick={task.cancel}>Stop</Button>
          ) : (
            <Button variant="primary" type="submit" icon={Play} disabled={!customOk}>Run</Button>
          )}
        </form>
        {custom.trim() && !customOk && (
          <p className="text-xs text-warn">Only artisan arguments here (no pipes, ;, $, or "php artisan" prefix). Use the Terminal tab for anything else.</p>
        )}
        <div className="flex items-center gap-2 text-xs text-muted">
          <Terminal className="size-3.5" />
          {last ? <span className="truncate">{task.running ? 'Running' : task.result?.ok ? 'Finished' : task.result ? 'Failed' : ''}: <span className="text-fg">{last}</span></span> : 'Output appears here.'}
          <span className="flex-1" />
          <span>runs as <b className="text-fg">{runAs || project.me}</b> in {project.path}</span>
          <button className="rounded p-1 hover:bg-panel-2 hover:text-fg" onClick={() => output.current?.clear()} title="Clear"><Trash2 className="size-3.5" /></button>
        </div>
        <TaskOutput ref={output} className="flex-1" />
      </div>

      {confirm && (
        <ConfirmModal title={`${confirm.label}?`} danger confirmText="Run it" onConfirm={async () => { confirm.run(); }} onClose={() => setConfirm(null)}>
          <p className="flex gap-2"><Power className="mt-0.5 size-4 shrink-0 text-bad" />{confirm.text}</p>
        </ConfirmModal>
      )}
    </div>
  );
}
