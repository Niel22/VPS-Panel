import { useState } from 'react';
import { Lock, Server, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.js';
import { Button, ErrorNote } from '../components/ui.jsx';

export default function LockScreen({ isSetup, onUnlocked }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const creating = !isSetup;

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (creating) {
      if (password.length < 8) return setError('Use at least 8 characters.');
      if (password !== confirm) return setError('Passwords do not match.');
    }
    setLoading(true);
    try {
      await api.post(creating ? '/api/auth/setup' : '/api/auth/unlock', { password });
      onUnlocked();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-line bg-panel p-7 shadow-xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex size-12 items-center justify-center rounded-xl bg-accent/15 text-accent">
            {creating ? <ShieldCheck className="size-6" /> : <Server className="size-6" />}
          </div>
          <h1 className="text-xl font-semibold">{creating ? 'Welcome to VPS Panel' : 'Unlock VPS Panel'}</h1>
          <p className="mt-1.5 text-sm text-muted">
            {creating
              ? 'Create a master password. It encrypts the server logins saved on this computer.'
              : 'Enter your master password to open your servers.'}
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <label className="label">Master password</label>
            <input className="input" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {creating && (
            <div>
              <label className="label">Confirm password</label>
              <input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
          )}
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" type="submit" loading={loading} icon={Lock} className="w-full justify-center">
            {creating ? 'Create & continue' : 'Unlock'}
          </Button>
        </div>

        {creating && (
          <p className="mt-5 text-center text-xs text-muted">
            There is no way to recover this password. If you forget it, delete the <code>data/</code> folder and add your servers again.
          </p>
        )}
      </form>
    </div>
  );
}
