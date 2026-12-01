// Full-screen editor for remote files, using the same editor as VS Code.
// Monaco is bundled locally (no CDN), and this file is lazy-loaded so the
// editor only downloads when you first open a file.
import { useEffect, useRef, useState } from 'react';
import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import { Download, Loader2, Save, X } from 'lucide-react';
import { api } from '../../lib/api.js';
import { bytes } from '../../lib/format.js';
import { Button } from '../ui.jsx';
import { ConfirmModal, toast } from '../dialogs.jsx';
import { download, filesUrl } from './fileUtils.js';

self.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === 'json') return new jsonWorker();
    if (['css', 'scss', 'less'].includes(label)) return new cssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new htmlWorker();
    if (['typescript', 'javascript'].includes(label)) return new tsWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

const SPECIAL = [
  [/\.blade\.php$/i, 'php'],
  [/^\.env(\..*)?$|\.env$/i, 'ini'],
  [/^(nginx\.conf)$|\/nginx\/|\.conf$/i, 'ini'],
  [/^(Dockerfile|Containerfile)(\..*)?$/i, 'dockerfile'],
  [/^\.(bashrc|bash_profile|profile|zshrc)$|\.(sh|bash)$/i, 'shell'],
  [/^\.(htaccess|gitignore|dockerignore|npmrc|editorconfig)$/i, 'ini'],
  [/\.(service|timer|socket)$/i, 'ini'],
  [/\.(log|txt)$/i, 'plaintext'],
  [/\.(vue|svelte)$/i, 'html'],
];

export function detectLanguage(name, path) {
  for (const [re, lang] of SPECIAL) if (re.test(name) || re.test(path)) return lang;
  const lower = name.toLowerCase();
  for (const l of monaco.languages.getLanguages()) {
    if (l.filenames?.some((f) => f.toLowerCase() === lower)) return l.id;
    if (l.extensions?.some((ext) => lower.endsWith(ext.toLowerCase()))) return l.id;
  }
  return 'plaintext';
}

const LANGS = ['plaintext', 'javascript', 'typescript', 'json', 'php', 'html', 'css', 'scss', 'shell', 'ini', 'yaml', 'xml', 'markdown', 'sql', 'python', 'dockerfile'];

export default function CodeEditor({ serverId, file, admin = false, onClose, onSaved }) {
  const [state, setState] = useState({ loading: true });
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState('');
  const [mtime, setMtime] = useState(null);
  const [saving, setSaving] = useState(false);
  const [lang, setLang] = useState(() => detectLanguage(file.name, file.path));
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [confirm, setConfirm] = useState(null); // 'close' | 'conflict'
  const dark = document.documentElement.classList.contains('dark');
  const dirty = !state.loading && !state.error && value !== saved;

  const saveRef = useRef(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    let cancelled = false;
    api.get(`${filesUrl(serverId, 'read')}?path=${encodeURIComponent(file.path)}${admin ? '&sudo=1' : ''}`)
      .then((d) => {
        if (cancelled) return;
        setValue(d.content);
        setSaved(d.content);
        setMtime(d.mtime);
        setState({ loading: false, size: d.size });
      })
      .catch((err) => !cancelled && setState({ loading: false, error: err.message, code: err.code }));
    return () => { cancelled = true; };
  }, [serverId, file.path, admin]);

  async function save(force = false) {
    if (saving) return;
    setSaving(true);
    const content = value;
    try {
      const r = await api.put(filesUrl(serverId, 'write'), { path: file.path, content, expectedMtime: mtime, force, sudo: admin });
      setSaved(content);
      setMtime(r.mtime);
      setState((s) => ({ ...s, size: r.size }));
      toast.success(`Saved ${file.name}`);
      onSaved?.();
    } catch (err) {
      if (err.code === 'CONFLICT') setConfirm('conflict');
      else toast.error(`Could not save: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }
  saveRef.current = save;

  function requestClose() {
    if (dirtyRef.current) setConfirm('close');
    else onClose();
  }

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current();
      }
      if (e.key === 'Escape' && !confirm) requestClose();
    };
    const onUnload = (e) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirm]);

  function onMount(editor) {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
    editor.onDidChangeCursorPosition((e) => setCursor({ line: e.position.lineNumber, col: e.position.column }));
    editor.focus();
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg">
      <header className="flex items-center gap-3 border-b border-line bg-panel px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="truncate">{file.name}</span>
            {dirty && <span className="size-2 rounded-full bg-warn" title="Unsaved changes" />}
            {admin && <span className="rounded bg-bad/15 px-1.5 py-0.5 text-[10px] font-semibold text-bad">EDITING AS ROOT</span>}
          </div>
          <div className="truncate font-mono text-xs text-muted">{file.path}</div>
        </div>
        <Button size="sm" variant="primary" icon={Save} loading={saving} disabled={!dirty} onClick={() => save()}>
          Save <span className="opacity-60">Ctrl+S</span>
        </Button>
        <Button size="icon" variant="ghost" icon={X} onClick={requestClose} title="Close (Esc)" />
      </header>

      <div className="relative min-h-0 flex-1">
        {state.loading && (
          <div className="flex h-full items-center justify-center text-muted"><Loader2 className="size-5 animate-spin" /></div>
        )}
        {state.error && (
          <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
            <p className="max-w-md text-sm text-muted">{state.error}</p>
            {['BINARY', 'TOO_LARGE'].includes(state.code) && (
              <Button icon={Download} onClick={() => download(serverId, [file.path], admin)}>Download instead</Button>
            )}
          </div>
        )}
        {!state.loading && !state.error && (
          <Editor
            value={value}
            language={lang}
            theme={dark ? 'vs-dark' : 'vs'}
            onChange={(v) => setValue(v ?? '')}
            onMount={onMount}
            options={{
              fontSize: 13.5,
              fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, Menlo, Consolas, monospace',
              minimap: { enabled: true },
              scrollBeyondLastLine: false,
              smoothScrolling: true,
              tabSize: 4,
              detectIndentation: true,
              renderWhitespace: 'selection',
              automaticLayout: true,
              wordWrap: lang === 'plaintext' || lang === 'markdown' ? 'on' : 'off',
            }}
          />
        )}
      </div>

      <footer className="flex items-center gap-4 border-t border-line bg-panel px-4 py-1.5 text-xs text-muted">
        <span>Ln {cursor.line}, Col {cursor.col}</span>
        {state.size != null && <span>{bytes(state.size)}</span>}
        <span className="flex-1" />
        <span>{dirty ? 'Unsaved changes' : 'Saved'}</span>
        <select value={lang} onChange={(e) => setLang(e.target.value)} className="rounded border border-line bg-panel-2 px-1.5 py-0.5 text-xs text-fg outline-none">
          {[...new Set([lang, ...LANGS])].map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </footer>

      {confirm === 'close' && (
        <ConfirmModal title="Discard changes?" danger confirmText="Discard" onConfirm={onClose} onClose={() => setConfirm(null)}>
          <p>You have unsaved changes in <b className="text-fg">{file.name}</b>. Close without saving?</p>
        </ConfirmModal>
      )}
      {confirm === 'conflict' && (
        <ConfirmModal title="File changed on the server" danger confirmText="Overwrite" onConfirm={() => save(true)} onClose={() => setConfirm(null)}>
          <p>Someone (or something) changed <b className="text-fg">{file.name}</b> on the server after you opened it. Saving will replace those changes with yours.</p>
        </ConfirmModal>
      )}
    </div>
  );
}
