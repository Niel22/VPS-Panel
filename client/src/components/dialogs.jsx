import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button, ErrorNote, Modal } from './ui.jsx';

// ---------- prompt / confirm ----------
export function PromptModal({ title, label, initial = '', placeholder, confirmText = 'OK', hint, selectBase, onSubmit, onClose }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    // Select "name" without the extension, like a desktop file manager.
    const dot = selectBase ? initial.lastIndexOf('.') : -1;
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, selectBase]);

  async function submit(e) {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(value.trim());
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={submit} disabled={!value.trim()}>{confirmText}</Button>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-3">
        {label && <label className="label">{label}</label>}
        <input ref={ref} className="input font-mono" value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} />
        {hint && <p className="text-xs text-muted">{hint}</p>}
        <ErrorNote>{error}</ErrorNote>
      </form>
    </Modal>
  );
}

export function ConfirmModal({ title, children, confirmText = 'Confirm', danger, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function go() {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={title}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={go} autoFocus>{confirmText}</Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-muted">
        {children}
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}

// ---------- toasts ----------
const toastBus = new EventTarget();
let toastId = 0;
export const toast = {
  show: (type, message) => toastBus.dispatchEvent(new CustomEvent('toast', { detail: { id: ++toastId, type, message } })),
  success: (m) => toast.show('success', m),
  error: (m) => toast.show('error', m),
  info: (m) => toast.show('info', m),
};

export function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const on = (e) => {
      const t = e.detail;
      setItems((list) => [...list.slice(-4), t]);
      setTimeout(() => setItems((list) => list.filter((x) => x.id !== t.id)), t.type === 'error' ? 7000 : 3500);
    };
    toastBus.addEventListener('toast', on);
    return () => toastBus.removeEventListener('toast', on);
  }, []);
  const icons = { success: [CheckCircle2, 'text-ok'], error: [XCircle, 'text-bad'], info: [Info, 'text-accent'], warn: [AlertTriangle, 'text-warn'] };
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-80 flex-col gap-2">
      {items.map((t) => {
        const [Icon, color] = icons[t.type] || icons.info;
        return (
          <div key={t.id} className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-line bg-panel px-3.5 py-3 text-sm shadow-xl">
            <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} />
            <div className="min-w-0 flex-1 break-words whitespace-pre-line">{t.message}</div>
            <button className="text-muted hover:text-fg" onClick={() => setItems((l) => l.filter((x) => x.id !== t.id))}>
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ---------- context menu ----------
export function ContextMenu({ x, y, items, onClose }) {
  const ref = useRef(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { innerWidth: w, innerHeight: h } = window;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.min(x, w - r.width - 8), top: y + r.height > h - 8 ? Math.max(8, y - r.height) : y });
  }, [x, y]);

  useEffect(() => {
    const close = (e) => !ref.current?.contains(e.target) && onClose();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="fixed z-50 min-w-[200px] rounded-xl border border-line bg-panel p-1 shadow-2xl" style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items.filter(Boolean).map((item, i) =>
        item === '-' ? (
          <div key={i} className="my-1 border-t border-line" />
        ) : (
          <button
            key={item.label}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick();
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition disabled:opacity-40 ${item.danger ? 'text-bad hover:bg-bad/10' : 'hover:bg-panel-2'}`}
          >
            {item.icon && <item.icon className="size-4 opacity-80" />}
            <span className="flex-1">{item.label}</span>
            {item.hint && <span className="text-xs text-muted">{item.hint}</span>}
          </button>
        ),
      )}
    </div>
  );
}
