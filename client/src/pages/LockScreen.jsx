import { useState } from 'react';
import { ArrowRight, Lock, Server } from 'lucide-react';
import { api } from '../lib/api.js';
import { BRAND } from '../lib/nav.js';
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
    <div className="relative flex min-h-full items-center justify-center overflow-hidden p-6">
      {/* subtle grid backdrop */}
      <div
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          backgroundImage: 'linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
          maskImage: 'radial-gradient(ellipse at center, black 10%, transparent 65%)',
        }}
      />
      <div className="relative w-full max-w-[360px]">
        <div className="mb-7 flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-lg bg-accent text-accent-fg shadow-sm">
            <Server className="size-5" />
          </div>
          <span className="text-lg font-semibold tracking-tight">{BRAND}</span>
        </div>
        <h1 className="text-[22px] font-semibold tracking-tight">{creating ? 'Set up your vault' : 'Welcome back'}</h1>
        <p className="mt-1.5 text-[13px] text-muted">
          {creating
            ? 'Choose a master password. It encrypts the server logins saved on this computer.'
            : 'Enter your master password to unlock your servers.'}
        </p>
        <form onSubmit={submit} className="mt-6 space-y-3">
          <div>
            <label className="label">Master password</label>
            <input className="input !h-9" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {creating && (
            <div>
              <label className="label">Confirm password</label>
              <input className="input !h-9" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
          )}
          <ErrorNote>{error}</ErrorNote>
          <Button variant="primary" type="submit" loading={loading} icon={creating ? Lock : undefined} className="!h-9 w-full justify-center">
            {creating ? 'Create vault' : 'Unlock'} {!creating && <ArrowRight className="size-4" />}
          </Button>
        </form>
        <p className="mt-6 text-[12px] text-faint">
          {creating
            ? 'There’s no way to recover this password. If you forget it, delete the data/ folder and add your servers again.'
            : 'Runs only on this computer — nothing is reachable from the internet.'}
        </p>
      </div>
    </div>
  );
}
