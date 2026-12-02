import { useEffect } from 'react';
import { Loader2, X } from 'lucide-react';

const VARIANTS = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover border-transparent shadow-sm',
  secondary: 'bg-panel text-fg hover:bg-panel-2 border-line hover:border-line-strong shadow-sm',
  ghost: 'bg-transparent text-muted hover:text-fg hover:bg-panel-2 border-transparent',
  danger: 'bg-bad/10 text-bad hover:bg-bad/15 border-bad/25',
};
const SIZES = {
  xs: 'h-6 px-2 text-[11px] gap-1 [&>svg]:size-3',
  sm: 'h-7 px-2.5 text-xs gap-1.5 [&>svg]:size-3.5',
  md: 'h-8 px-3 text-[13px] gap-2 [&>svg]:size-4',
  icon: 'size-7 justify-center [&>svg]:size-4',
};

export function Button({ variant = 'secondary', size = 'md', loading, icon: Icon, children, className = '', ...props }) {
  return (
    <button
      className={`inline-flex shrink-0 items-center rounded-md border font-medium whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-45 ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
      disabled={loading || props.disabled}
      {...props}
    >
      {loading ? <Loader2 className="animate-spin" /> : Icon ? <Icon /> : null}
      {children}
    </button>
  );
}

export function Modal({ title, description, onClose, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/55 p-4 pt-[10vh] backdrop-blur-[2px]" onMouseDown={onClose}>
      <div className={`flex max-h-[80vh] w-full ${width} flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-xl`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
            {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
          </div>
          <Button variant="ghost" size="icon" icon={X} onClick={onClose} aria-label="Close" className="-mr-1.5" />
        </div>
        <div className="overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line bg-panel-2/50 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function StatusDot({ status, className = '' }) {
  const color = {
    connected: 'bg-ok shadow-[0_0_0_3px_color-mix(in_srgb,var(--ok)_18%,transparent)]',
    connecting: 'bg-warn animate-pulse',
    error: 'bg-bad shadow-[0_0_0_3px_color-mix(in_srgb,var(--bad)_18%,transparent)]',
  }[status] || 'bg-faint';
  return <span className={`inline-block size-[7px] shrink-0 rounded-full ${color} ${className}`} />;
}

export function Card({ title, icon: Icon, action, children, className = '', padded = true }) {
  return (
    <section className={`rounded-lg border border-line bg-panel shadow-sm ${className}`}>
      {(title || action) && (
        <header className="flex min-h-11 items-center justify-between gap-3 px-4 pt-1">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold">
            {Icon && <Icon className="size-4 text-muted" />}
            {title}
          </h3>
          {action}
        </header>
      )}
      <div className={padded ? 'px-4 pb-4' : ''}>{children}</div>
    </section>
  );
}

const TONES = {
  neutral: 'bg-panel-2 text-muted border-line',
  accent: 'bg-accent/10 text-accent border-accent/20',
  ok: 'bg-ok/10 text-ok border-ok/20',
  warn: 'bg-warn/10 text-warn border-warn/25',
  bad: 'bg-bad/10 text-bad border-bad/20',
};
export function Badge({ tone = 'neutral', children, className = '', icon: Icon, mono }) {
  return (
    <span className={`inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[11px] font-medium whitespace-nowrap ${mono ? 'font-mono' : ''} ${TONES[tone]} ${className}`}>
      {Icon && <Icon className="size-3" />}
      {children}
    </span>
  );
}

export function ProgressBar({ value, tone = 'accent', className = '' }) {
  const tones = { accent: 'bg-accent', ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad' };
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-panel-3 ${className}`}>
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
  const ys = points.map((v) => height - (v / top) * (height - 3) - 1.5);
  const line = ys.map((y, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${y.toFixed(1)}`).join(' ');
  const id = `g${Math.abs(color.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 1e6}`;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }}>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.22" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${height} L0,${height} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function ErrorNote({ children }) {
  if (!children) return null;
  return <div className="rounded-md border border-bad/25 bg-bad/8 px-3 py-2 text-[13px] whitespace-pre-line text-bad">{children}</div>;
}

export function EmptyState({ icon: Icon, title, children, action, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-16 text-center ${className}`}>
      {Icon && (
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl border border-line bg-panel-2 text-muted shadow-sm">
          <Icon className="size-5" />
        </div>
      )}
      {title && <h3 className="text-[15px] font-semibold tracking-tight">{title}</h3>}
      {children && <div className="mt-1.5 max-w-md text-[13px] text-muted">{children}</div>}
      {action && <div className="mt-5 flex gap-2">{action}</div>}
    </div>
  );
}

// Underlined sub-navigation used inside sections.
export function SubTabs({ tabs, value, onChange, className = '', right }) {
  return (
    <nav className={`flex items-center gap-0.5 overflow-x-auto border-b border-line bg-panel px-3 whitespace-nowrap ${className}`}>
      {tabs.map(([id, label, Icon, extra]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          className={`relative flex h-10 items-center gap-1.5 px-2.5 text-[13px] font-medium transition-colors ${value === id ? 'text-fg' : 'text-muted hover:text-fg'}`}
        >
          {Icon && <Icon className="size-3.5" />} {label} {extra}
          {value === id && <span className="absolute inset-x-1.5 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
      {right && <div className="ml-auto flex items-center gap-1.5 pl-3">{right}</div>}
    </nav>
  );
}

// Compact pill switcher.
export function Segmented({ options, value, onChange, className = '' }) {
  return (
    <div className={`inline-flex rounded-md border border-line bg-panel-2 p-0.5 ${className}`}>
      {options.map(([id, label, Icon]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          className={`flex h-6 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition ${value === id ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg'}`}
        >
          {Icon && <Icon className="size-3.5" />} {label}
        </button>
      ))}
    </div>
  );
}

export function Kbd({ children }) {
  return <kbd className="kbd">{children}</kbd>;
}

// Consistent table styling.
export const tableCls = {
  table: 'w-full text-[13px]',
  thead: 'sticky top-0 z-10 bg-panel text-[11px] font-medium tracking-wide text-muted uppercase',
  th: 'h-9 border-b border-line px-3 text-left font-medium first:pl-4 last:pr-4',
  tr: 'border-b border-line/70 transition-colors hover:bg-panel-2/60',
  td: 'h-11 px-3 first:pl-4 last:pr-4',
};
