// Runs a list of shell steps (a deploy) one after another, streaming output.
// Stops at the first failing step. Cancelling kills the whole process group
// on the server (npm, node, build tools…), not just the shell.
import { StringDecoder } from 'node:string_decoder';
import { asRoot, getClient, q } from './manager.js';

// The wrapper keeps stdin open as a "cancel wire": when we send EOF, the
// watcher kills the step's process group.
function wrapStep(command) {
  return `bash -c ${q([
    'exec 3<&0',
    'set -m',
    `bash -c ${q(command)} </dev/null &`,
    'p=$!',
    'set +m',
    '( cat <&3 >/dev/null 2>&1; kill -TERM -- -$p 2>/dev/null; sleep 3; kill -KILL -- -$p 2>/dev/null ) >/dev/null 2>&1 &',
    'w=$!',
    'wait $p; c=$?',
    'kill $w 2>/dev/null',
    'exit $c',
  ].join('\n'))}`;
}

function runOne(client, { command, input }, onOutput, register) {
  return new Promise((resolve) => {
    client.exec(command, (err, stream) => {
      if (err) {
        onOutput(`\n${err.message}\n`);
        return resolve(255);
      }
      register(stream);
      if (input) stream.write(input); // sudo password, read before the cancel wire
      let code = null;
      const out = new StringDecoder('utf8');
      const errOut = new StringDecoder('utf8');
      stream.on('data', (d) => onOutput(out.write(d)));
      stream.stderr.on('data', (d) => onOutput(errOut.write(d)));
      stream.on('exit', (c, signal) => {
        code = c ?? (signal ? 130 : 255);
        stream.end(); // release the cancel watcher
      });
      stream.on('close', () => resolve(code ?? 255));
    });
  });
}

// Build the exec command for one step, optionally as another user (via root).
function buildStep(serverId, cwd, prefix, command, asUser, stepRoot = false) {
  const inner = `${prefix}cd ${q(cwd)} && ${command}`;
  // A single step can ask for root (e.g. reload PHP-FPM) while the rest run as the owner.
  if (stepRoot) return asRoot(serverId, wrapStep(inner));
  if (!asUser) return { command: wrapStep(inner), input: '' };
  if (asUser.root) return asRoot(serverId, wrapStep(inner));
  const asOwner = `runuser -u ${q(asUser.user)} -- env HOME=${q(asUser.home)} USER=${q(asUser.user)} bash -c ${q(inner)}`;
  return asRoot(serverId, wrapStep(asOwner));
}

/**
 * steps: [{ label, command }]; each runs as `<prefix>cd <cwd> && <command>`.
 * asUser: { user, home } to run as that user (needs root). Returns { cancel() }.
 */
export function runSteps(serverId, { cwd, steps, prefix = '', asUser = null, onOutput, onStep, onDone }) {
  const client = getClient(serverId);
  let cancelled = false;
  let current = null;

  (async () => {
    const started = Date.now();
    for (let i = 0; i < steps.length; i++) {
      if (cancelled) break;
      const step = steps[i];
      onStep(i, 'running');
      onOutput(`\n\x1b[1;36m▶ ${step.label}\x1b[0m\n\x1b[90m$ ${step.command}\x1b[0m\n`);
      const t0 = Date.now();
      const code = await runOne(client, buildStep(serverId, cwd, prefix, step.command, asUser, step.root), onOutput, (s) => (current = s));
      current = null;
      const duration = Date.now() - t0;
      if (cancelled) {
        onStep(i, 'cancelled', code, duration);
        break;
      }
      if (code !== 0) {
        onStep(i, 'failed', code, duration);
        onOutput(`\n\x1b[1;31m✖ "${step.label}" failed (exit code ${code}). Stopped here.\x1b[0m\n`);
        return onDone({ ok: false, failedStep: i, duration: Date.now() - started });
      }
      onStep(i, 'ok', 0, duration);
    }
    if (cancelled) {
      onOutput('\n\x1b[1;33m■ Cancelled.\x1b[0m\n');
      return onDone({ ok: false, cancelled: true, duration: Date.now() - started });
    }
    onOutput(`\n\x1b[1;32m✔ All steps finished in ${((Date.now() - started) / 1000).toFixed(1)}s.\x1b[0m\n`);
    onDone({ ok: true, duration: Date.now() - started });
  })().catch((err) => {
    onOutput(`\n${err.message}\n`);
    onDone({ ok: false, error: err.message });
  });

  return {
    cancel() {
      cancelled = true;
      current?.end();
    },
  };
}
