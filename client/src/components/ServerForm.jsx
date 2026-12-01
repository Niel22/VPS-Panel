import { useRef, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, FileKey, KeyRound, Plug } from 'lucide-react';
import { api } from '../lib/api.js';
import { Button, ErrorNote, Modal } from './ui.jsx';

const COLORS = ['#4f8cff', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6', '#ec4899', '#64748b'];

export default function ServerForm({ server, onClose, onSaved }) {
  const editing = !!server;
  const [form, setForm] = useState({
    name: server?.name || '',
    host: server?.host || '',
    port: server?.port || 22,
    username: server?.username || 'root',
    authType: server?.authType || 'password',
    password: '',
    privateKey: '',
    passphrase: '',
    sudoPassword: '',
    color: server?.color || COLORS[0],
  });
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState(null);
  const fileRef = useRef(null);

  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));
    setTest(null);
  };

  function payload() {
    const p = { ...form, port: Number(form.port) || 22 };
    if (editing) p.id = server.id;
    return p;
  }

  async function runTest() {
    setError('');
    setTest(null);
    setTesting(true);
    try {
      setTest(await api.post('/api/servers/test', payload()));
    } catch (err) {
      setError(err.message);
    } finally {
      setTesting(false);
    }
  }

  async function save(e) {
    e?.preventDefault();
    setError('');
    setSaving(true);
    try {
      const { id, ...body } = payload();
      const saved = editing ? await api.put(`/api/servers/${server.id}`, body) : await api.post('/api/servers', body);
      onSaved(saved);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function loadKeyFile(e) {
    const file = e.target.files?.[0];
    if (file) set('privateKey')(await file.text());
    e.target.value = '';
  }

  const savedHint = (has) => (editing && has ? 'Saved — leave empty to keep' : '');

  return (
    <Modal
      title={editing ? `Edit ${server.name}` : 'Add a server'}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button icon={Plug} loading={testing} onClick={runTest}>Test connection</Button>
          <Button variant="primary" loading={saving} onClick={save}>{editing ? 'Save changes' : 'Add server'}</Button>
        </>
      }
    >
      <form onSubmit={save} className="space-y-4">
        <div className="grid grid-cols-[1fr_auto] gap-3">
          <div>
            <label className="label">Name</label>
            <input className="input" placeholder="e.g. Production API" value={form.name} onChange={set('name')} autoFocus />
          </div>
          <div>
            <label className="label">Color</label>
            <div className="flex h-[38px] items-center gap-1.5">
              {COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => set('color')(c)}
                  className={`size-5 rounded-full transition ${form.color === c ? 'ring-2 ring-fg ring-offset-2 ring-offset-panel' : 'opacity-70 hover:opacity-100'}`}
                  style={{ background: c }}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-[1fr_90px] gap-3">
          <div>
            <label className="label">Host / IP address</label>
            <input className="input font-mono" placeholder="203.0.113.10" value={form.host} onChange={set('host')} />
          </div>
          <div>
            <label className="label">SSH port</label>
            <input className="input font-mono" type="number" value={form.port} onChange={set('port')} />
          </div>
        </div>

        <div>
          <label className="label">Username</label>
          <input className="input font-mono" placeholder="root" value={form.username} onChange={set('username')} />
        </div>

        <div>
          <label className="label">Login with</label>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-panel-2 p-1">
            {[['password', 'Password', KeyRound], ['key', 'SSH key', FileKey]].map(([value, text, Icon]) => (
              <button
                type="button"
                key={value}
                onClick={() => set('authType')(value)}
                className={`flex items-center justify-center gap-2 rounded-md py-1.5 text-sm font-medium transition ${form.authType === value ? 'bg-panel text-fg shadow-sm' : 'text-muted hover:text-fg'}`}
              >
                <Icon className="size-4" /> {text}
              </button>
            ))}
          </div>
        </div>

        {form.authType === 'password' ? (
          <div>
            <label className="label">Password</label>
            <div className="relative">
              <input
                className="input pr-10"
                type={showPw ? 'text' : 'password'}
                placeholder={savedHint(server?.hasPassword)}
                value={form.password}
                onChange={set('password')}
              />
              <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted hover:text-fg">
                {showPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="label !mb-0">Private key</label>
                <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => fileRef.current?.click()}>
                  Load from file…
                </button>
                <input ref={fileRef} type="file" className="hidden" onChange={loadKeyFile} />
              </div>
              <textarea
                className="input h-28 resize-none font-mono text-xs"
                placeholder={savedHint(server?.hasPrivateKey) || '-----BEGIN OPENSSH PRIVATE KEY-----\n…'}
                value={form.privateKey}
                onChange={set('privateKey')}
                spellCheck={false}
              />
              <p className="mt-1 text-xs text-muted">Usually in <code>~/.ssh/id_ed25519</code> or <code>~/.ssh/id_rsa</code> (the file without .pub).</p>
            </div>
            <div>
              <label className="label">Key passphrase (if any)</label>
              <input className="input" type="password" placeholder={savedHint(server?.hasPassphrase)} value={form.passphrase} onChange={set('passphrase')} />
            </div>
          </>
        )}

        {form.username.trim() && form.username.trim() !== 'root' && (
          <div>
            <label className="label">Sudo password (optional)</label>
            <input className="input" type="password" placeholder={savedHint(server?.hasSudoPassword) || (form.authType === 'password' ? 'Leave empty to use the login password' : 'Needed to restart services, edit system files…')} value={form.sudoPassword} onChange={set('sudoPassword')} />
            <p className="mt-1 text-xs text-muted">Lets the app do admin tasks (restart nginx, edit configs) as root. Not needed if your user has passwordless sudo.</p>
          </div>
        )}

        <ErrorNote>{error}</ErrorNote>

        {test?.ok && (
          <div className="rounded-lg border border-ok/30 bg-ok/10 px-3 py-2.5 text-sm">
            <div className="flex items-center gap-2 font-medium text-ok">
              <CheckCircle2 className="size-4" /> Connected successfully
            </div>
            {test.info && (
              <div className="mt-1 text-muted">
                {test.info.os} · {test.info.hostname} · logged in as {test.info.user}
                {test.info.sudo && test.info.sudo !== 'root' && (
                  <span className={['password', 'nopasswd'].includes(test.info.sudo) ? 'text-ok' : 'text-warn'}>
                    {' · '}{{ password: 'sudo works', nopasswd: 'sudo works (no password)', 'needs-password': 'sudo needs a password', 'wrong-password': 'sudo password is wrong', denied: 'no sudo rights', unavailable: 'sudo not installed' }[test.info.sudo]}
                  </span>
                )}
              </div>
            )}
            <div className="mt-1 font-mono text-xs break-all text-muted">Host key: SHA256:{test.fingerprint}</div>
          </div>
        )}
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
