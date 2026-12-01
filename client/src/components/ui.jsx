import { useEffect } from 'react';
import { Loader2, X } from 'lucide-react';

const VARIANTS = {
  primary: 'bg-accent text-accent-fg hover:brightness-110 border-transparent',
  secondary: 'bg-panel-2 text-fg hover:bg-line border-line',
  ghost: 'bg-transparent text-muted hover:text-fg hover:bg-panel-2 border-transparent',
  danger: 'bg-bad/10 text-bad hover:bg-bad/20 border-bad/30',
};

export function Button({ variant = 'secondary', size = 'md', loading, icon: Icon, children, className = '', ...props }) {
  const sizes = { sm: 'h-8 px-2.5 text-xs gap-1.5', md: 'h-9 px-3.5 text-sm gap-2', icon: 'h-8 w-8 justify-center' };
  return (
    <button
      className={`inline-flex shrink-0 items-center rounded-lg border font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${sizes[size]} ${className}`}
      disabled={loading || props.disabled}
      {...props}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : Icon ? <Icon className="size-4" /> : null}
      {children}
    </button>
  );
}

export function Modal({ title, onClose, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div className={`flex max-h-[90vh] w-full ${width} flex-col rounded-2xl border border-line bg-panel shadow-2xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <Button variant="ghost" size="icon" icon={X} onClick={onClose} aria-label="Close" />
        </div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function StatusDot({ status, className = '' }) {
  const color = {
    connected: 'bg-ok',
    connecting: 'bg-warn animate-pulse',
    error: 'bg-bad',
  }[status] || 'bg-muted/50';
  return <span className={`inline-block size-2 shrink-0 rounded-full ${color} ${className}`} />;
}

export function Card({ title, icon: Icon, action, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-line bg-panel ${className}`}>
      {(title || action) && (
        <header className="flex items-center justify-between px-4 pt-3.5 pb-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold tracking-wide text-muted uppercase">
            {Icon && <Icon className="size-3.5" />}
            {title}
          </h3>
          {action}
        </header>
      )}
      <div className="px-4 pb-4">{children}</div>
    </section>
  );
}

export function ProgressBar({ value, tone = 'accent' }) {
  const tones = { accent: 'bg-accent', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
      <div className={`h-full rounded-full transition-all duration-500 ${tones[tone]}`} style={{ width: `${Math.max(0, Math.min(100, value || 0))}%` }} />
    </div>
  );
}

export function Sparkline({ data, max, color = 'var(--accent)', height = 40 }) {
  const w = 200;
  const points = data.filter((v) => v != null);
  if (points.length < 2) return <div style={{ height }} />;
  const top = max ?? Math.max(...points, 1);
  const step = w / (points.length - 1);
  const ys = points.map((v) => height - (v / top) * (height - 2) - 1);
  const line = ys.map((y, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${y.toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }}>
      <path d={`${line} L${w},${height} L0,${height} Z`} fill={color} opacity="0.12" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{children}</div>;
}
