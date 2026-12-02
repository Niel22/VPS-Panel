import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp, ChevronRight, ClipboardPaste, Copy, Download, Eye, EyeOff, FileArchive, FilePlus2, FolderInput, FolderOpen,
  FolderPlus, Gauge, Home, Link2, Loader2, MoreHorizontal, PackageOpen, Pencil, RefreshCw, Scissors, Search, ShieldCheck,
  SquarePen, Trash2, Upload, X, CheckCircle2, XCircle, Shield, ShieldAlert,
} from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button } from '../ui.jsx';
import { ConfirmModal, ContextMenu, PromptModal, toast } from '../dialogs.jsx';
import PermissionsDialog from './PermissionsDialog.jsx';
import { ARCHIVE_RE, download, filesUrl, formatDate, iconFor, isDirLike, joinPath, parentOf, uploadFile } from './fileUtils.js';

const CodeEditor = lazy(() => import('./CodeEditor.jsx'));
const NOT_EDITABLE = /\.(png|jpe?g|gif|webp|ico|bmp|avif|mp4|mkv|webm|mov|avi|mp3|wav|ogg|flac|m4a|pdf|zip|tar|gz|tgz|bz2|xz|7z|rar|woff2?|ttf|otf|eot|so|bin|exe|iso|img|sqlite|db)$/i;

function Breadcrumbs({ path, onNavigate }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(path);
  useEffect(() => setValue(path), [path]);
  const parts = path === '/' ? [] : path.split('/').slice(1);

  if (editing) {
    return (
      <form
        className="min-w-0 flex-1"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          if (value.trim()) onNavigate(value.trim());
        }}
      >
        <input
          autoFocus
          className="input !py-1.5 font-mono text-xs"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => setEditing(false)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        />
      </form>
    );
  }
  return (
    <div
      className="flex min-w-0 flex-1 cursor-text items-center overflow-x-auto rounded-lg border border-line bg-panel-2 px-1.5 py-1 font-mono text-xs"
      onClick={(e) => e.target === e.currentTarget && setEditing(true)}
      title="Click empty space to type a path"
    >
      <button className="rounded px-1.5 py-0.5 hover:bg-line" onClick={() => onNavigate('/')}>/</button>
      {parts.map((p, i) => (
        <span key={i} className="flex shrink-0 items-center">
          <ChevronRight className="size-3 text-muted" />
          <button className="rounded px-1.5 py-0.5 hover:bg-line" onClick={() => onNavigate('/' + parts.slice(0, i + 1).join('/'))}>{p}</button>
        </span>
      ))}
      <span className="min-w-6 flex-1 self-stretch" onClick={() => setEditing(true)} />
    </div>
  );
}

function UploadPanel({ uploads, onClear }) {
  if (!uploads.length) return null;
  const done = uploads.filter((u) => u.status !== 'uploading' && u.status !== 'queued').length;
  return (
    <div className="absolute right-4 bottom-4 z-20 w-80 rounded-xl border border-line bg-panel shadow-2xl">
      <div className="flex items-center justify-between border-b border-line px-3.5 py-2.5 text-sm font-medium">
        Uploads {done}/{uploads.length}
        {done === uploads.length && <button className="text-muted hover:text-fg" onClick={onClear}><X className="size-4" /></button>}
      </div>
      <div className="max-h-60 space-y-2.5 overflow-y-auto p-3.5">
        {uploads.map((u) => (
          <div key={u.id}>
            <div className="mb-1 flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate">{u.name}</span>
              {u.status === 'done' && <CheckCircle2 className="size-3.5 text-ok" />}
              {u.status === 'error' && <XCircle className="size-3.5 text-bad" />}
              {u.status === 'uploading' && <span className="text-muted tabular-nums">{Math.round(u.progress * 100)}%</span>}
              {u.status === 'queued' && <span className="text-muted">waiting</span>}
            </div>
            {u.status === 'error' ? (
              <div className="text-xs text-bad">{u.error}</div>
            ) : (
              <div className="h-1 overflow-hidden rounded-full bg-panel-2">
                <div className={`h-full rounded-full ${u.status === 'done' ? 'bg-ok' : 'bg-accent'}`} style={{ width: `${(u.status === 'done' ? 1 : u.progress) * 100}%` }} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function FileManager({ server, active, navigate }) {
  const serverId = server.id;
  const connected = server.status === 'connected';
  const storeKey = `files:${serverId}`;
  const [data, setData] = useState(null); // { path, parent, entries }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [anchor, setAnchor] = useState(null);
  const [showHidden, setShowHidden] = useState(() => localStorage.getItem('files:hidden') !== '0');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState({ key: 'name', dir: 1 });
  const [dirSizes, setDirSizes] = useState({});
  const [clipboard, setClipboard] = useState(null); // { op: 'copy' | 'move', entries }
  const [dialog, setDialog] = useState(null);
  const [menu, setMenu] = useState(null);
  const [editing, setEditing] = useState(null);
  const [uploads, setUploads] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [admin, setAdmin] = useState(false); // run file actions as root via sudo
  const isRoot = server.info?.sudo === 'root';
  const canSudo = ['password', 'nopasswd'].includes(server.info?.sudo);
  const adminHint = (err) => {
    if (err?.code === 'EACCES' && !admin && canSudo) err.message = `${err.message} — turn on Admin mode (top right) to do this as root.`;
    return err;
  };
  const fileInput = useRef(null);
  const rootRef = useRef(null);
  const path = data?.path;

  const loadSeq = useRef(0);
  const load = useCallback(async (target, { keepSelection = false } = {}) => {
    const seq = ++loadSeq.current; // only the newest request may update the view
    setLoading(true);
    try {
      const d = await api.get(`${filesUrl(serverId, 'list')}?path=${encodeURIComponent(target)}${admin ? '&sudo=1' : ''}`).catch((e) => { throw adminHint(e); });
      if (seq !== loadSeq.current) return d;
      setData(d);
      setError('');
      localStorage.setItem(storeKey, d.path);
      if (!keepSelection) {
        setSelected(new Set());
        setAnchor(null);
        setFilter('');
      } else {
        setSelected((s) => new Set([...s].filter((p) => d.entries.some((e) => e.path === p))));
      }
      if (!keepSelection) setDirSizes({});
      return d;
    } catch (err) {
      if (!data) setError(err.message);
      else toast.error(err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [serverId, storeKey, data, admin]);

  const refresh = useCallback(() => path && load(path, { keepSelection: true }).catch(() => {}), [path, load]);

  // First load (and reload after reconnecting).
  useEffect(() => {
    if (!active || !connected) return;
    if (data) {
      refresh();
      return;
    }
    if (navigate) return; // the navigate effect loads the requested folder
    (async () => {
      const saved = localStorage.getItem(storeKey);
      try {
        await load(saved || (await api.get(filesUrl(serverId, 'home'))).path);
      } catch {
        if (saved) load('/').catch(() => {});
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, connected]);

  useEffect(() => localStorage.setItem('files:hidden', showHidden ? '1' : '0'), [showHidden]);

  // Another tab asked to show a folder (and maybe open a file in the editor).
  useEffect(() => {
    if (!navigate || !connected) return;
    if (navigate.admin && canSudo) setAdmin(true); // e.g. editing an Nginx config
    load(navigate.path)
      .then(() => {
        if (navigate.file) setEditing({ name: navigate.file.split('/').pop(), path: navigate.file });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate?.n]);

  const visible = useMemo(() => {
    if (!data) return [];
    const f = filter.trim().toLowerCase();
    const list = data.entries.filter((e) => (showHidden || !e.name.startsWith('.')) && (!f || e.name.toLowerCase().includes(f)));
    const val = (e) => {
      if (sort.key === 'size') return isDirLike(e) ? dirSizes[e.path] ?? -1 : e.size;
      if (sort.key === 'mtime') return e.mtime;
      if (sort.key === 'owner') return e.owner;
      return e.name.toLowerCase();
    };
    return list.sort((a, b) => {
      const d = Number(isDirLike(b)) - Number(isDirLike(a));
      if (d) return d;
      const va = val(a);
      const vb = val(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [data, filter, showHidden, sort, dirSizes]);

  const selection = visible.filter((e) => selected.has(e.path));

  // ---------- actions ----------
  const post = (action, body) => api.post(filesUrl(serverId, action), { ...body, sudo: admin }).catch((e) => { throw adminHint(e); });
  const dl = (list) => download(serverId, list, admin);

  // Switching admin mode re-reads the folder (root may see more).
  useEffect(() => {
    if (path) load(path, { keepSelection: true }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin]);

  function open(entry) {
    if (isDirLike(entry)) return load(entry.path).catch(() => {});
    if (NOT_EDITABLE.test(entry.name)) return dl([entry.path]);
    setEditing(entry);
  }

  const ask = (props) => setDialog({ kind: 'prompt', ...props });
  const confirm = (props) => setDialog({ kind: 'confirm', ...props });

  function newItem(kind) {
    ask({
      title: kind === 'folder' ? 'New folder' : 'New file',
      label: 'Name',
      placeholder: kind === 'folder' ? 'my-folder' : 'example.txt',
      confirmText: 'Create',
      onSubmit: async (name) => {
        const r = await post(kind === 'folder' ? 'mkdir' : 'touch', { dir: path, name });
        await refresh();
        setSelected(new Set([r.path]));
        if (kind === 'file') setEditing({ name, path: r.path });
      },
    });
  }

  function rename(entry) {
    ask({
      title: 'Rename',
      label: 'New name',
      initial: entry.name,
      selectBase: !isDirLike(entry),
      confirmText: 'Rename',
      onSubmit: async (name) => {
        if (name === entry.name) return;
        const r = await post('rename', { path: entry.path, name });
        await refresh();
        setSelected(new Set([r.path]));
      },
    });
  }

  function remove(entries) {
    confirm({
      title: entries.length === 1 ? `Delete ${entries[0].name}?` : `Delete ${entries.length} items?`,
      danger: true,
      confirmText: 'Delete',
      body: (
        <>
          <p>This permanently deletes {entries.length === 1 ? 'it' : 'them'} from the server{entries.some(isDirLike) ? ', including everything inside the folders' : ''}. There is no recycle bin.</p>
          <ul className="max-h-40 overflow-y-auto rounded-lg bg-panel-2 px-3 py-2 font-mono text-xs text-fg">
            {entries.map((e) => <li key={e.path} className="truncate">{e.path}</li>)}
          </ul>
        </>
      ),
      onConfirm: async () => {
        await post('delete', { paths: entries.map((e) => e.path) });
        toast.success(entries.length === 1 ? `Deleted ${entries[0].name}` : `Deleted ${entries.length} items`);
        await refresh();
      },
    });
  }

  async function transfer(op, entries, dest, overwrite = false) {
    try {
      await post(op, { paths: entries.map((e) => e.path), dest, overwrite });
      toast.success(`${op === 'copy' ? 'Copied' : 'Moved'} ${entries.length === 1 ? entries[0].name : `${entries.length} items`}`);
      if (op === 'move') setClipboard(null);
      await refresh();
    } catch (err) {
      if (err.code === 'EXISTS') {
        confirm({
          title: 'Replace existing items?',
          danger: true,
          confirmText: 'Replace',
          body: <p>These already exist in <span className="font-mono">{dest}</span>: <b className="text-fg">{err.names.join(', ')}</b>. Replace them?</p>,
          onConfirm: async () => { setTimeout(() => transfer(op, entries, dest, true)); },
        });
      } else toast.error(err.message);
    }
  }

  function transferTo(op, entries) {
    ask({
      title: op === 'copy' ? 'Copy to…' : 'Move to…',
      label: 'Destination folder',
      initial: path,
      confirmText: op === 'copy' ? 'Copy' : 'Move',
      // Run after the prompt closes, so a follow-up "replace?" dialog isn't closed with it.
      onSubmit: async (dest) => {
        setTimeout(() => transfer(op, entries, dest));
      },
    });
  }

  function paste() {
    if (clipboard) transfer(clipboard.op, clipboard.entries, path);
  }

  function compress(entries) {
    const hasZip = server.info?.tools?.includes('zip');
    const base = entries.length === 1 ? entries[0].name.replace(/\.[^.]+$/, '') || entries[0].name : 'archive';
    ask({
      title: 'Compress',
      label: 'Archive name',
      initial: `${base}.${hasZip ? 'zip' : 'tar.gz'}`,
      selectBase: true,
      hint: 'End the name with .zip or .tar.gz to choose the format.',
      confirmText: 'Compress',
      onSubmit: async (name) => {
        const format = name.toLowerCase().endsWith('.zip') ? 'zip' : 'tar.gz';
        const r = await post('compress', { paths: entries.map((e) => e.path), name, format });
        toast.success(`Created ${r.path.split('/').pop()}`);
        await refresh();
        setSelected(new Set([r.path]));
      },
    });
  }

  async function extract(entry, dest) {
    try {
      toast.info(`Extracting ${entry.name}…`);
      await post('extract', { path: entry.path, dest });
      toast.success(`Extracted ${entry.name}`);
      await refresh();
    } catch (err) {
      toast.error(err.message);
    }
  }

  function extractTo(entry) {
    ask({
      title: 'Extract to folder',
      label: 'Destination folder (created if missing)',
      initial: joinPath(path, entry.name.replace(ARCHIVE_RE, '')),
      confirmText: 'Extract',
      onSubmit: async (dest) => {
        setTimeout(() => extract(entry, dest));
      },
    });
  }

  async function calcSizes(entries) {
    try {
      const { sizes } = await post('du', { paths: entries.map((e) => e.path) });
      setDirSizes((s) => ({ ...s, ...sizes }));
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function startUploads(files) {
    if (!files.length || !path) return;
    const dest = path;
    const adminNow = admin;
    const existing = new Set(data.entries.map((e) => e.name));
    const clashes = files.filter((f) => existing.has(f.name));
    const go = async () => {
      const batch = files.map((f) => ({ id: `${Date.now()}-${Math.random()}`, name: f.name, file: f, progress: 0, status: 'queued' }));
      setUploads((u) => [...u.filter((x) => x.status === 'uploading' || x.status === 'queued'), ...batch]);
      const update = (id, patch) => setUploads((list) => list.map((u) => (u.id === id ? { ...u, ...patch } : u)));
      for (const item of batch) {
        update(item.id, { status: 'uploading' });
        try {
          await uploadFile(serverId, dest, item.file, (p) => update(item.id, { progress: p }), adminNow);
          update(item.id, { status: 'done', progress: 1 });
        } catch (err) {
          update(item.id, { status: 'error', error: err.message });
        }
      }
      if (dest === pathRef.current) load(dest, { keepSelection: true }).catch(() => {});
    };
    if (clashes.length) {
      confirm({
        title: 'Replace existing files?',
        danger: true,
        confirmText: 'Replace',
        body: <p>{clashes.length === 1 ? 'This file already exists' : 'These files already exist'} here: <b className="text-fg">{clashes.map((f) => f.name).join(', ')}</b>.</p>,
        onConfirm: async () => { go(); }, // don't keep the dialog open during uploads
      });
    } else go();
  }
  const pathRef = useRef(path);
  pathRef.current = path;

  const copyText = (text) => navigator.clipboard?.writeText(text).then(() => toast.success('Path copied'));

  function menuFor(entries) {
    if (!entries.length) {
      return [
        { label: 'New file', icon: FilePlus2, onClick: () => newItem('file') },
        { label: 'New folder', icon: FolderPlus, onClick: () => newItem('folder') },
        { label: 'Upload files', icon: Upload, onClick: () => fileInput.current?.click() },
        clipboard && { label: `Paste ${clipboard.entries.length} item${clipboard.entries.length > 1 ? 's' : ''}`, icon: ClipboardPaste, hint: 'Ctrl+V', onClick: paste },
        '-',
        { label: 'Refresh', icon: RefreshCw, onClick: refresh },
        { label: 'Copy current path', icon: Link2, onClick: () => copyText(path) },
      ];
    }
    const one = entries.length === 1 ? entries[0] : null;
    const isArchive = one && !isDirLike(one) && ARCHIVE_RE.test(one.name);
    return [
      one && isDirLike(one) && { label: 'Open', icon: FolderOpen, hint: 'Enter', onClick: () => open(one) },
      one && !isDirLike(one) && !NOT_EDITABLE.test(one.name) && { label: 'Edit', icon: SquarePen, hint: 'Enter', onClick: () => setEditing(one) },
      { label: 'Download', icon: Download, hint: entries.length > 1 || (one && isDirLike(one)) ? '.tar.gz' : '', onClick: () => dl(entries.map((e) => e.path)) },
      '-',
      one && { label: 'Rename', icon: Pencil, hint: 'F2', onClick: () => rename(one) },
      { label: 'Copy', icon: Copy, hint: 'Ctrl+C', onClick: () => setClipboard({ op: 'copy', entries }) },
      { label: 'Cut', icon: Scissors, hint: 'Ctrl+X', onClick: () => setClipboard({ op: 'move', entries }) },
      { label: 'Move to…', icon: FolderInput, onClick: () => transferTo('move', entries) },
      { label: 'Copy to…', icon: Copy, onClick: () => transferTo('copy', entries) },
      '-',
      { label: 'Permissions & owner…', icon: ShieldCheck, onClick: () => setDialog({ kind: 'perms', entries }) },
      { label: 'Compress…', icon: FileArchive, onClick: () => compress(entries) },
      isArchive && { label: 'Extract here', icon: PackageOpen, onClick: () => extract(one, path) },
      isArchive && { label: 'Extract to folder…', icon: PackageOpen, onClick: () => extractTo(one) },
      entries.some(isDirLike) && { label: 'Calculate folder size', icon: Gauge, onClick: () => calcSizes(entries.filter(isDirLike)) },
      one && { label: 'Copy path', icon: Link2, onClick: () => copyText(one.path) },
      '-',
      { label: 'Delete', icon: Trash2, hint: 'Del', danger: true, onClick: () => remove(entries) },
    ];
  }

  // ---------- selection & keyboard ----------
  function clickRow(e, entry, index) {
    if (e.shiftKey && anchor != null) {
      const a = visible.findIndex((x) => x.path === anchor);
      const [from, to] = a < index ? [a, index] : [index, a];
      setSelected(new Set(visible.slice(from, to + 1).map((x) => x.path)));
    } else if (e.ctrlKey || e.metaKey) {
      setSelected((s) => {
        const n = new Set(s);
        n.has(entry.path) ? n.delete(entry.path) : n.add(entry.path);
        return n;
      });
      setAnchor(entry.path);
    } else {
      setSelected(new Set([entry.path]));
      setAnchor(entry.path);
    }
  }

  function toggleCheck(entry) {
    setSelected((s) => {
      const n = new Set(s);
      n.has(entry.path) ? n.delete(entry.path) : n.add(entry.path);
      return n;
    });
    setAnchor(entry.path);
  }

  function onKeyDown(e) {
    if (dialog || editing || menu || e.target.closest('input, textarea, select')) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'a') {
      e.preventDefault();
      setSelected(new Set(visible.map((x) => x.path)));
    } else if (mod && key === 'c' && selection.length) setClipboard({ op: 'copy', entries: selection });
    else if (mod && key === 'x' && selection.length) setClipboard({ op: 'move', entries: selection });
    else if (mod && key === 'v' && clipboard) paste();
    else if (e.key === 'Delete' && selection.length) remove(selection);
    else if (e.key === 'F2' && selection.length === 1) {
      e.preventDefault();
      rename(selection[0]);
    } else if (e.key === 'Enter' && selection.length === 1) open(selection[0]);
    else if (e.key === 'Backspace' && data?.parent) load(data.parent).catch(() => {});
    else if (e.key === 'Escape') setSelected(new Set());
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = visible.findIndex((x) => x.path === anchor);
      const next = visible[Math.max(0, Math.min(visible.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        setSelected(new Set([next.path]));
        setAnchor(next.path);
        document.getElementById(`row-${serverId}-${next.path}`)?.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  // ---------- render ----------
  const sortBy = (key) => setSort((s) => ({ key, dir: s.key === key ? -s.dir : 1 }));
  const SortHead = ({ k, children, className = '' }) => (
    <th className={`cursor-pointer py-2 pr-3 font-medium select-none hover:text-fg ${className}`} onClick={() => sortBy(k)}>
      {children} {sort.key === k ? (sort.dir === 1 ? '↑' : '↓') : ''}
    </th>
  );
  const allChecked = visible.length > 0 && visible.every((e) => selected.has(e.path));
  const selectionSize = selection.reduce((n, e) => n + (isDirLike(e) ? dirSizes[e.path] || 0 : e.size), 0);

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted">
        {error ? (
          <div className="text-center">
            <p className="mb-3">{error}</p>
            <Button icon={Home} onClick={() => load('/').catch(() => {})}>Open /</Button>
          </div>
        ) : (
          <Loader2 className="size-5 animate-spin" />
        )}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="relative flex h-full flex-col outline-none"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setDragOver(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragOver(false);
        const items = [...e.dataTransfer.items].filter((it) => it.kind === 'file');
        const files = items.filter((it) => !it.webkitGetAsEntry?.()?.isDirectory).map((it) => it.getAsFile()).filter(Boolean);
        if (files.length < items.length) toast.info('Folders can’t be dropped yet — zip them first, upload, then use Extract.');
        startUploads(files);
      }}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-2">
        <Button size="icon" variant="ghost" icon={ArrowUp} disabled={!data.parent} onClick={() => load(data.parent).catch(() => {})} title="Up one folder (Backspace)" />
        <Button size="icon" variant="ghost" icon={Home} onClick={async () => load((await api.get(filesUrl(serverId, 'home'))).path).catch(() => {})} title="Home folder" />
        <Button size="icon" variant="ghost" icon={RefreshCw} onClick={refresh} title="Refresh" className={loading ? '[&>svg]:animate-spin' : ''} />
        <Breadcrumbs path={data.path} onNavigate={(p) => load(p).catch(() => {})} />
        <div className="relative w-44">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
          <input className="input !py-1.5 pl-8 text-xs" placeholder="Filter this folder" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <Button size="icon" variant="ghost" icon={showHidden ? Eye : EyeOff} onClick={() => setShowHidden((v) => !v)} title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'} />
        <div className="mx-1 h-5 w-px bg-line" />
        <Button size="sm" icon={FilePlus2} onClick={() => newItem('file')}>File</Button>
        <Button size="sm" icon={FolderPlus} onClick={() => newItem('folder')}>Folder</Button>
        <Button size="sm" variant="primary" icon={Upload} onClick={() => fileInput.current?.click()}>Upload</Button>
        {!isRoot && (
          <Button
            size="sm"
            variant={admin ? 'danger' : 'ghost'}
            icon={admin ? ShieldAlert : Shield}
            disabled={!canSudo}
            onClick={() => setAdmin((a) => !a)}
            title={canSudo ? (admin ? 'Admin mode is ON: actions run as root. Click to turn off.' : 'Turn on to open and change files your user can’t access (runs as root via sudo).') : 'Admin mode needs sudo. Add your sudo password in the server settings.'}
          >
            Admin
          </Button>
        )}
        <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => { startUploads([...e.target.files]); e.target.value = ''; }} />
      </div>

      {admin && (
        <div className="flex items-center gap-2 border-b border-bad/30 bg-bad/10 px-3 py-1.5 text-xs text-bad">
          <ShieldAlert className="size-3.5" /> Admin mode: everything here runs as <b>root</b>. New files will be owned by root — fix ownership with Permissions if your app needs it.
        </div>
      )}

      {/* Selection / clipboard bar */}
      {(selection.length > 0 || clipboard) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-accent/5 px-3 py-1.5 text-xs">
          {selection.length > 0 && (
            <>
              <span className="font-medium">{selection.length} selected{selectionSize ? ` · ${bytes(selectionSize)}` : ''}</span>
              <Button size="sm" variant="ghost" icon={Download} onClick={() => dl(selection.map((e) => e.path))}>Download</Button>
              <Button size="sm" variant="ghost" icon={Copy} onClick={() => setClipboard({ op: 'copy', entries: selection })}>Copy</Button>
              <Button size="sm" variant="ghost" icon={Scissors} onClick={() => setClipboard({ op: 'move', entries: selection })}>Cut</Button>
              <Button size="sm" variant="ghost" icon={FileArchive} onClick={() => compress(selection)}>Compress</Button>
              <Button size="sm" variant="ghost" icon={ShieldCheck} onClick={() => setDialog({ kind: 'perms', entries: selection })}>Permissions</Button>
              <Button size="sm" variant="ghost" icon={Trash2} className="!text-bad" onClick={() => remove(selection)}>Delete</Button>
              <Button size="sm" variant="ghost" icon={MoreHorizontal} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, entries: selection }); }} />
            </>
          )}
          {clipboard && (
            <span className="ml-auto flex items-center gap-2">
              <span className="text-muted">{clipboard.op === 'copy' ? 'Copied' : 'Cut'} {clipboard.entries.length} item{clipboard.entries.length > 1 ? 's' : ''}</span>
              <Button size="sm" variant="primary" icon={ClipboardPaste} onClick={paste}>Paste here</Button>
              <Button size="icon" variant="ghost" icon={X} onClick={() => setClipboard(null)} title="Clear clipboard" />
            </span>
          )}
        </div>
      )}

      {/* File list */}
      <div
        className="min-h-0 flex-1 overflow-auto"
        onContextMenu={(e) => {
          if (e.target.closest('tr[data-row]')) return;
          e.preventDefault();
          setSelected(new Set());
          setMenu({ x: e.clientX, y: e.clientY, entries: [] });
        }}
        onClick={(e) => !e.target.closest('tr[data-row]') && setSelected(new Set())}
      >
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-panel text-xs text-muted">
            <tr className="border-b border-line text-left">
              <th className="w-9 py-2 pl-3">
                <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={allChecked} onChange={() => setSelected(allChecked ? new Set() : new Set(visible.map((x) => x.path)))} />
              </th>
              <SortHead k="name">Name</SortHead>
              <SortHead k="size" className="w-28 text-right">Size</SortHead>
              <th className="w-32 py-2 pr-3 font-medium">Permissions</th>
              <SortHead k="owner" className="w-36">Owner</SortHead>
              <SortHead k="mtime" className="w-40">Modified</SortHead>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {data.parent && !filter && (
              <tr className="cursor-pointer border-b border-line/50 text-muted hover:bg-panel-2/60" onDoubleClick={() => load(data.parent).catch(() => {})}>
                <td />
                <td className="py-1.5 pr-3" colSpan={6}>
                  <span className="flex items-center gap-2.5"><ArrowUp className="size-4" /> ..</span>
                </td>
              </tr>
            )}
            {visible.map((e, i) => {
              const [Icon, color] = iconFor(e);
              const isSel = selected.has(e.path);
              const isCut = clipboard?.op === 'move' && clipboard.entries.some((c) => c.path === e.path);
              return (
                <tr
                  key={e.path}
                  id={`row-${serverId}-${e.path}`}
                  data-row
                  className={`group cursor-default border-b border-line/50 select-none ${isSel ? 'bg-accent/10' : 'hover:bg-panel-2/60'} ${isCut ? 'opacity-50' : ''}`}
                  onClick={(ev) => clickRow(ev, e, i)}
                  onDoubleClick={() => open(e)}
                  onContextMenu={(ev) => {
                    ev.preventDefault();
                    const entries = isSel ? selection : [e];
                    if (!isSel) {
                      setSelected(new Set([e.path]));
                      setAnchor(e.path);
                    }
                    setMenu({ x: ev.clientX, y: ev.clientY, entries });
                  }}
                >
                  <td className="py-1.5 pl-3" onClick={(ev) => ev.stopPropagation()}>
                    <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={isSel} onChange={() => toggleCheck(e)} />
                  </td>
                  <td className="max-w-0 py-1.5 pr-3">
                    <span className="flex items-center gap-2.5">
                      <Icon className="size-4 shrink-0" style={{ color }} />
                      <span className={`truncate ${isDirLike(e) ? 'font-medium' : ''}`}>{e.name}</span>
                      {e.type === 'link' && <span className="truncate font-mono text-xs text-muted">→ {e.target}</span>}
                    </span>
                  </td>
                  <td className="py-1.5 pr-3 text-right text-xs text-muted tabular-nums">
                    {isDirLike(e) ? (dirSizes[e.path] != null ? bytes(dirSizes[e.path]) : '—') : bytes(e.size)}
                  </td>
                  <td className="py-1.5 pr-3 font-mono text-xs text-muted">
                    <span title={e.perms}>{e.perms.slice(1)}</span> <span className="opacity-60">{e.mode.slice(-3)}</span>
                  </td>
                  <td className="truncate py-1.5 pr-3 text-xs text-muted">{e.owner}:{e.group}</td>
                  <td className="py-1.5 pr-3 text-xs whitespace-nowrap text-muted">{formatDate(e.mtime)}</td>
                  <td className="py-1.5 pr-2" onClick={(ev) => ev.stopPropagation()}>
                    <button
                      className="rounded p-1 text-muted opacity-0 group-hover:opacity-100 hover:bg-line hover:text-fg"
                      onClick={(ev) => {
                        const r = ev.currentTarget.getBoundingClientRect();
                        const entries = isSel ? selection : [e];
                        if (!isSel) setSelected(new Set([e.path]));
                        setMenu({ x: r.right - 200, y: r.bottom + 4, entries });
                      }}
                    >
                      <MoreHorizontal className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2 py-16 text-sm text-muted">
            <FolderOpen className="size-8 opacity-40" />
            {filter ? 'Nothing matches your filter.' : 'This folder is empty. Drop files here to upload.'}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center gap-3 border-t border-line bg-panel px-3 py-1.5 text-xs text-muted">
        <span>{visible.length} item{visible.length === 1 ? '' : 's'}{data.entries.length !== visible.length ? ` (${data.entries.length - visible.length} hidden)` : ''}</span>
        <span className="flex-1" />
        <span className="hidden md:inline">Double-click to open · Right-click for more · Drag files here to upload</span>
      </div>

      {dragOver && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent/10">
          <div className="rounded-xl bg-panel px-5 py-3 text-sm font-medium shadow-xl">
            Drop to upload to <span className="font-mono">{data.path}</span>
          </div>
        </div>
      )}

      <UploadPanel uploads={uploads} onClear={() => setUploads([])} />

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuFor(menu.entries)} onClose={() => setMenu(null)} />}

      {dialog?.kind === 'prompt' && <PromptModal {...dialog} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'confirm' && (
        <ConfirmModal title={dialog.title} danger={dialog.danger} confirmText={dialog.confirmText} onConfirm={dialog.onConfirm} onClose={() => setDialog(null)}>
          {dialog.body}
        </ConfirmModal>
      )}
      {dialog?.kind === 'perms' && <PermissionsDialog serverId={serverId} entries={dialog.entries} admin={admin} onClose={() => setDialog(null)} onDone={() => { toast.success('Permissions updated'); refresh(); }} />}

      {editing && (
        <Suspense fallback={<div className="fixed inset-0 z-40 flex items-center justify-center bg-bg/80"><Loader2 className="size-6 animate-spin text-muted" /></div>}>
          <CodeEditor
            serverId={serverId}
            file={editing}
            admin={admin}
            onClose={() => {
              setEditing(null);
              rootRef.current?.focus();
            }}
            onSaved={refresh}
          />
        </Suspense>
      )}
    </div>
  );
}
