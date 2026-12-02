// Real-time channel: connection status, live stats and interactive terminals.
import { StringDecoder } from 'node:string_decoder';
import { Server } from 'socket.io';
import { isLocalRequest, isValidToken, tokenFromCookieHeader } from '../auth.js';
import { canBeRoot, connInfo, events, exec, getClient, q, streamCommand } from '../ssh/manager.js';
import { collectStats, resetStats } from '../ssh/stats.js';
import { runSteps } from '../ssh/tasks.js';
import { NODE_PREFIX } from '../routes/node.js';
import { recordDeploy } from '../storage/deploys.js';
import { addHistory } from '../storage/history.js';
import { getDeploy } from '../storage/deploys.js';
import { vault } from '../storage/vault.js';
import { deployMessage, sendNotification } from '../notify.js';

const STATS_INTERVAL = 2000;

export function attachSockets(httpServer) {
  const io = new Server(httpServer, {
    destroyUpgrade: false, // let Vite's HMR websocket share the server in dev
    maxHttpBufferSize: 1e6,
  });

  io.use((socket, next) => {
    const { headers } = socket.handshake;
    if (!isLocalRequest(headers)) return next(new Error('Forbidden'));
    if (!isValidToken(tokenFromCookieHeader(headers.cookie))) return next(new Error('Locked'));
    next();
  });

  events.on('status', (id, status) => io.emit('server:status', { id, ...status }));

  // ---- live stats: one poller per server, shared by every viewer ----
  const pollers = new Map(); // serverId -> { timer, busy }
  const room = (id) => `stats:${id}`;

  function startPoller(id) {
    if (pollers.has(id)) return;
    const p = { busy: false, timer: null };
    const tick = async () => {
      if (p.busy) return;
      p.busy = true;
      try {
        io.to(room(id)).emit('stats:update', { id, stats: await collectStats(id) });
      } catch (err) {
        io.to(room(id)).emit('stats:error', { id, error: err.message });
      } finally {
        p.busy = false;
      }
    };
    p.timer = setInterval(tick, STATS_INTERVAL);
    pollers.set(id, p);
    tick();
  }

  function stopPollerIfIdle(id) {
    const size = io.sockets.adapter.rooms.get(room(id))?.size || 0;
    if (size === 0 && pollers.has(id)) {
      clearInterval(pollers.get(id).timer);
      pollers.delete(id);
      resetStats(id);
    }
  }

  events.on('closed', (id) => {
    if (pollers.has(id)) {
      clearInterval(pollers.get(id).timer);
      pollers.delete(id);
      resetStats(id);
    }
  });

  io.on('connection', (socket) => {
    const terminals = new Map(); // termId -> ssh stream
    const pendingClose = new Set(); // closed before the shell finished opening
    let gone = false;

    socket.on('stats:subscribe', ({ id } = {}) => {
      if (!id) return;
      socket.join(room(id));
      startPoller(id);
    });

    socket.on('stats:unsubscribe', ({ id } = {}) => {
      if (!id) return;
      socket.leave(room(id));
      stopPollerIfIdle(id);
    });

    socket.on('term:open', ({ serverId, termId, cols = 80, rows = 24 } = {}, ack = () => {}) => {
      let client;
      try {
        client = getClient(serverId);
      } catch (err) {
        return ack({ error: err.message });
      }
      if (typeof termId !== 'string' || terminals.has(termId)) return ack({ error: 'Invalid terminal id' });
      client.shell({ term: 'xterm-256color', cols, rows }, (err, stream) => {
        if (err) return ack({ error: err.message });
        if (gone || pendingClose.delete(termId)) {
          stream.close();
          return ack({ error: 'Closed' });
        }
        terminals.set(termId, stream);
        const out = new StringDecoder('utf8');
        const errOut = new StringDecoder('utf8');
        stream.on('data', (d) => socket.emit('term:data', { termId, data: out.write(d) }));
        stream.stderr.on('data', (d) => socket.emit('term:data', { termId, data: errOut.write(d) }));
        stream.on('close', () => {
          terminals.delete(termId);
          socket.emit('term:exit', { termId });
        });
        ack({ ok: true });
      });
    });

    socket.on('term:input', ({ termId, data } = {}) => {
      const s = terminals.get(termId);
      if (s && typeof data === 'string') s.write(data);
    });

    socket.on('term:resize', ({ termId, cols, rows } = {}) => {
      const s = terminals.get(termId);
      if (s && cols > 0 && rows > 0) s.setWindow(rows, cols, 0, 0);
    });

    socket.on('term:close', ({ termId } = {}) => {
      const s = terminals.get(termId);
      if (s) s.close();
      else if (termId) pendingClose.add(termId);
      terminals.delete(termId);
    });

    // ---- logs: file tail or journal, one-off or live ----
    const logStreams = new Map(); // streamId -> { stop }

    socket.on('logs:start', ({ serverId, streamId, source = {}, lines = 200, follow = true } = {}, ack = () => {}) => {
      if (typeof streamId !== 'string' || logStreams.has(streamId)) return ack({ error: 'Invalid stream id' });
      const n = Math.max(1, Math.min(10000, Number(lines) || 200));
      let command;
      if (source.type === 'file' && typeof source.path === 'string' && source.path.startsWith('/')) {
        command = `tail -n ${n} ${follow ? '-F ' : ''}-- ${q(source.path)}`;
      } else if (source.type === 'journal') {
        const unit = source.unit ? ` -u ${q(String(source.unit))}` : '';
        command = `journalctl --no-pager -o short-iso -n ${n}${unit}${follow ? ' -f' : ''}`;
      } else {
        return ack({ error: 'Unknown log source' });
      }
      try {
        const root = canBeRoot(serverId);
        const handle = streamCommand(serverId, command, {
          root,
          follow,
          onData: (data) => socket.emit('logs:data', { streamId, data }),
          onEnd: (code) => {
            logStreams.delete(streamId);
            socket.emit('logs:end', { streamId, code });
          },
        });
        logStreams.set(streamId, handle);
        ack({ ok: true, root });
      } catch (err) {
        ack({ error: err.message });
      }
    });

    // ---- tasks: multi-step jobs such as deploys ----
    const tasks = new Map(); // taskId -> { cancel }

    // record: { kind, key } saves the result as that app's last deploy.
    // runAs: run every step as this user (e.g. the Laravel project owner).
    // meta (deploys): { ref, from, incoming, skipped } — saved with the history entry.
    socket.on('task:run', async ({ serverId, taskId, cwd, steps, app, record, runAs, meta } = {}, ack = () => {}) => {
      if (typeof taskId !== 'string' || tasks.has(taskId)) return ack({ error: 'Invalid task id' });
      if (typeof cwd !== 'string' || !cwd.startsWith('/')) return ack({ error: 'Invalid folder' });
      const list = Array.isArray(steps) ? steps.filter((s) => s && s.enabled !== false && String(s.command || '').trim()).slice(0, 20) : [];
      if (!list.length) return ack({ error: 'No steps to run' });
      const rec = record || (app ? { kind: 'node', key: app } : null);
      tasks.set(taskId, { cancel() {} }); // reserve the id while we prepare
      try {
        let asUser = null;
        const me = connInfo(serverId)?.user;
        if (runAs === 'root' && me !== 'root') {
          if (!canBeRoot(serverId)) throw new Error('This needs root. Add your sudo password in the server settings.');
          asUser = { root: true };
        } else if (runAs && runAs !== me) {
          if (!/^[a-z_][a-z0-9_.-]*\$?$/i.test(runAs)) throw new Error('Invalid user');
          if (!canBeRoot(serverId)) throw new Error(`Running as ${runAs} needs root. Add your sudo password in the server settings.`);
          const pw = await exec(serverId, `getent passwd ${q(runAs)}`);
          const home = pw.stdout.trim().split(':')[5];
          if (!home) throw new Error(`User ${runAs} not found on the server`);
          asUser = { user: runAs, home };
        }
        const stepList = list.map((s) => ({ label: String(s.label || 'Step'), command: String(s.command), root: s.root === true }));
        if (stepList.some((s) => s.root) && !canBeRoot(serverId)) throw new Error('One of the steps needs root. Add your sudo password in the server settings.');
        const startedAt = Date.now();
        let log = '';
        const stepStatus = stepList.map((s) => ({ label: s.label, status: 'pending', duration: null }));
        const handle = runSteps(serverId, {
          cwd,
          asUser,
          prefix: NODE_PREFIX,
          steps: stepList,
          onOutput: (data) => {
            if (rec && log.length < 2_000_000) log += data;
            socket.emit('task:output', { taskId, data });
          },
          onStep: (index, status, code, duration) => {
            if (stepStatus[index]) Object.assign(stepStatus[index], { status, duration: duration ?? null });
            socket.emit('task:step', { taskId, index, status, code, duration });
          },
          onDone: async (result) => {
            tasks.delete(taskId);
            if (rec?.kind && rec?.key) {
              recordDeploy(serverId, rec.kind, rec.key, { at: startedAt, ...result });
              // Which commit is live now?
              // In release mode cwd is the releases folder; the live code is in ./current.
              const after = await exec(serverId, `cd ${q(cwd)} && { [ -d current ] && cd current; true; } && git -c safe.directory=* log -1 --format='%h%x1f%s' 2>/dev/null; true`).catch(() => ({ stdout: '' }));
              const [short, subject] = after.stdout.trim().split('\x1f');
              try {
                addHistory(serverId, rec.kind, rec.key, {
                  at: startedAt,
                  finishedAt: Date.now(),
                  ok: !!result.ok,
                  cancelled: !!result.cancelled,
                  failedStep: result.failedStep ?? null,
                  duration: result.duration ?? Date.now() - startedAt,
                  runAs: asUser?.user || (asUser?.root ? 'root' : me),
                  ref: meta?.ref || null,
                  from: meta?.from || null,
                  to: short ? { short, subject } : null,
                  incoming: meta?.incoming ?? null,
                  skipped: Array.isArray(meta?.skipped) ? meta.skipped.slice(0, 20).map(String) : [],
                  steps: stepStatus,
                  log,
                });
              } catch { /* vault locked mid-deploy */ }
              // Webhook notification (Slack / Discord / Telegram), if configured.
              const hook = getDeploy(serverId, rec.kind, rec.key)?.notify?.webhook;
              if (hook && !result.cancelled) {
                const name = rec.kind === 'node' ? rec.key : rec.key.split('/').pop();
                sendNotification(hook, deployMessage({
                  name, server: vault.getServer(serverId)?.name, ok: result.ok, cancelled: result.cancelled, to: short ? { short, subject } : null,
                  duration: result.duration, failedLabel: stepStatus[result.failedStep]?.label, rolledBack: /switching back to the previous release/.test(log),
                })).catch(() => {});
              }
            }
            socket.emit('task:done', { taskId, ...result });
          },
        });
        tasks.set(taskId, handle);
        ack({ ok: true, steps: list.length, runAs: asUser?.user || me });
      } catch (err) {
        tasks.delete(taskId);
        ack({ error: err.message });
      }
    });

    socket.on('task:cancel', ({ taskId } = {}) => tasks.get(taskId)?.cancel());

    socket.on('logs:stop', ({ streamId } = {}) => {
      logStreams.get(streamId)?.stop();
      logStreams.delete(streamId);
    });

    socket.on('disconnecting', () => {
      const ids = [...socket.rooms].filter((r) => r.startsWith('stats:')).map((r) => r.slice(6));
      setImmediate(() => ids.forEach(stopPollerIfIdle));
    });

    socket.on('disconnect', () => {
      gone = true;
      for (const l of logStreams.values()) l.stop();
      for (const t of tasks.values()) t.cancel();
      logStreams.clear();
      for (const s of terminals.values()) s.close();
      terminals.clear();
    });
  });

  return io;
}
