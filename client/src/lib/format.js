export function bytes(n, digits = 1) {
  if (n == null || Number.isNaN(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = Math.abs(n);
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${units[i]}`;
}

export const rate = (n) => (n == null ? '—' : `${bytes(n)}/s`);

export function duration(seconds) {
  if (!seconds) return '—';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

export const pct = (n, digits = 0) => (n == null || Number.isNaN(n) ? '—' : `${n.toFixed(digits)}%`);

export function level(p) {
  if (p == null) return 'accent';
  if (p >= 90) return 'bad';
  if (p >= 75) return 'warn';
  return 'ok';
}
