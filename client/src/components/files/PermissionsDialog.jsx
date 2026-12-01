import { useState } from 'react';
import { api } from '../../lib/api.js';
import { Button, ErrorNote, Modal } from '../ui.jsx';
import { filesUrl, isDirLike } from './fileUtils.js';

const WHO = [['Owner', 6], ['Group', 3], ['Others', 0]];
const WHAT = [['Read', 4], ['Write', 2], ['Execute', 1]];
const PRESETS = [
  ['644', 'Files (web)'],
  ['755', 'Folders / scripts'],
  ['600', 'Private (.env, keys)'],
  ['775', 'Shared w/ group'],
];

export default function PermissionsDialog({ serverId, entries, admin = false, onClose, onDone }) {
  const first = entries[0];
  const [mode, setMode] = useState(entries.length === 1 ? first.mode.slice(-3) : '644');
  const [recursive, setRecursive] = useState(false);
  const [owner, setOwner] = useState(entries.length === 1 ? first.owner : '');
  const [group, setGroup] = useState(entries.length === 1 ? first.group : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const hasDir = entries.some(isDirLike);
  const valid = /^[0-7]{3}$/.test(mode);
  const bits = valid ? parseInt(mode, 8) : 0;

  const toggle = (shift, bit) => setMode((((bits ^ (bit << shift)) & 0o777).toString(8)).padStart(3, '0'));

  const ownerChanged = entries.length === 1 ? owner !== first.owner || group !== first.group : !!(owner || group);
  const modeChanged = entries.length === 1 ? mode !== first.mode.slice(-3) : true;

  async function apply() {
    setError('');
    setBusy(true);
    const paths = entries.map((e) => e.path);
    try {
      if (modeChanged || recursive) await api.post(filesUrl(serverId, 'chmod'), { paths, mode, recursive, sudo: admin });
      if (ownerChanged) await api.post(filesUrl(serverId, 'chown'), { paths, owner, group, recursive, sudo: admin });
      onDone();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={entries.length === 1 ? `Permissions — ${first.name}` : `Permissions — ${entries.length} items`}
      onClose={onClose}
      width="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={apply}>Apply</Button>
        </>
      }
    >
      <div className="space-y-5">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-muted">
              <th className="pb-2 text-left font-medium" />
              {WHAT.map(([label]) => <th key={label} className="pb-2 font-medium">{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {WHO.map(([who, shift]) => (
              <tr key={who} className="border-t border-line">
                <td className="py-2 font-medium">{who}</td>
                {WHAT.map(([what, bit]) => (
                  <td key={what} className="py-2 text-center">
                    <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={!!(bits & (bit << shift))} onChange={() => toggle(shift, bit)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex items-end gap-3">
          <div className="w-24">
            <label className="label">Numeric</label>
            <input className="input text-center font-mono" maxLength={3} value={mode} onChange={(e) => setMode(e.target.value.replace(/[^0-7]/g, ''))} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map(([m, label]) => (
              <button key={m} onClick={() => setMode(m)} className={`rounded-md border px-2 py-1 text-xs transition ${mode === m ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-panel-2'}`} title={label}>
                {m} <span className="text-muted">{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Owner</label>
            <input className="input font-mono" placeholder="e.g. www-data" value={owner} onChange={(e) => setOwner(e.target.value.trim())} />
          </div>
          <div>
            <label className="label">Group</label>
            <input className="input font-mono" placeholder="e.g. www-data" value={group} onChange={(e) => setGroup(e.target.value.trim())} />
          </div>
        </div>

        {hasDir && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
            Apply to everything inside the folder{entries.length > 1 ? 's' : ''} too
          </label>
        )}
        <p className="text-xs text-muted">Changing the owner usually needs root. If you log in as a normal user, this may fail with "Operation not permitted".</p>
        <ErrorNote>{error}</ErrorNote>
      </div>
    </Modal>
  );
}
