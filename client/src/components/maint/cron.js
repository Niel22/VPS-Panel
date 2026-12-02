// Crontab text ⇄ editable entries. Disabled jobs are kept as "#off# <job>"
// lines; a "# comment" right above a job is treated as its description.
const OFF = '#off# ';
const JOB_RE = /^(@(?:reboot|yearly|annually|monthly|weekly|daily|midnight|hourly))\s+(.+)$|^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/;

export function parseCron(raw) {
  const lines = raw.replace(/\n$/, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    let enabled = true;
    let body = t;
    if (t.startsWith(OFF)) {
      enabled = false;
      body = t.slice(OFF.length);
    } else if (!t || t.startsWith('#') || /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(t)) {
      out.push({ kind: 'other', line });
      continue;
    }
    const m = body.match(JOB_RE);
    if (!m) {
      out.push({ kind: 'other', line });
      continue;
    }
    // A plain comment directly above becomes the description.
    let desc = '';
    const prev = out[out.length - 1];
    if (prev?.kind === 'other' && /^#\s+\S/.test(prev.line.trim()) && !prev.line.trim().startsWith(OFF)) {
      desc = prev.line.trim().replace(/^#\s+/, '');
      out.pop();
    }
    out.push({ kind: 'job', id: `${i}-${Math.random().toString(36).slice(2, 7)}`, enabled, schedule: m[1] || m[3], command: m[2] || m[4], desc });
  }
  return out;
}

export function serializeCron(entries) {
  const lines = [];
  for (const e of entries) {
    if (e.kind !== 'job') {
      lines.push(e.line);
      continue;
    }
    if (e.desc) lines.push(`# ${e.desc.replace(/\n/g, ' ')}`);
    lines.push(`${e.enabled ? '' : OFF}${e.schedule} ${e.command.replace(/\n/g, ' ')}`);
  }
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text ? `${text}\n` : '';
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const pad = (n) => String(n).padStart(2, '0');

// Plain-English description for the common schedule shapes.
export function describe(schedule) {
  const at = {
    '@reboot': 'When the server starts', '@hourly': 'Every hour', '@daily': 'Every day at midnight', '@midnight': 'Every day at midnight',
    '@weekly': 'Every Sunday at midnight', '@monthly': 'On the 1st of every month', '@yearly': 'Every 1 January', '@annually': 'Every 1 January',
  }[schedule];
  if (at) return at;
  const f = schedule.split(/\s+/);
  if (f.length !== 5) return schedule;
  const [mi, h, dom, mon, dow] = f;
  const num = (x) => /^\d+$/.test(x);
  if (f.every((x) => x === '*')) return 'Every minute';
  if (/^\*\/\d+$/.test(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${mi.slice(2)} minutes`;
  if (num(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every hour at :${pad(mi)}`;
  if (num(mi) && /^\*\/\d+$/.test(h) && dom === '*' && mon === '*' && dow === '*') return `Every ${h.slice(2)} hours at :${pad(mi)}`;
  const time = num(mi) && num(h) ? `${pad(h)}:${pad(mi)}` : null;
  if (time && dom === '*' && mon === '*' && dow === '*') return `Every day at ${time}`;
  if (time && dom === '*' && mon === '*' && num(dow)) return `Every ${DAYS[Number(dow)]} at ${time}`;
  if (time && dom === '*' && mon === '*' && dow === '1-5') return `Weekdays at ${time}`;
  if (time && num(dom) && mon === '*' && dow === '*') return `Day ${dom} of every month at ${time}`;
  return schedule;
}

export function validSchedule(s) {
  if (/^@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)$/.test(s)) return true;
  const f = s.trim().split(/\s+/);
  return f.length === 5 && f.every((x) => /^[\d*/,\-a-zA-Z]+$/.test(x));
}
