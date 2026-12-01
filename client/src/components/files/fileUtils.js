import {
  File, FileArchive, FileAudio, FileCode2, FileCog, FileImage, FileJson, FileLock, FileSpreadsheet, FileTerminal,
  FileText, FileVideo, Folder, FolderSymlink, Link2Off,
} from 'lucide-react';

export const filesUrl = (serverId, action) => `/api/servers/${serverId}/files/${action}`;

export function joinPath(dir, name) {
  return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

export function parentOf(p) {
  if (p === '/') return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

export const isDirLike = (e) => e.type === 'dir' || (e.type === 'link' && e.targetType === 'dir');

export const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2?|tar\.xz|txz|gz)$/i;

const EXT_ICONS = [
  [/\.(png|jpe?g|gif|svg|webp|ico|bmp|avif)$/i, FileImage, '#a855f7'],
  [/\.(mp4|mkv|webm|mov|avi)$/i, FileVideo, '#ec4899'],
  [/\.(mp3|wav|ogg|flac|m4a)$/i, FileAudio, '#ec4899'],
  [ARCHIVE_RE, FileArchive, '#f59e0b'],
  [/\.(json|lock)$/i, FileJson, '#eab308'],
  [/\.(csv|xlsx?|ods)$/i, FileSpreadsheet, '#22c55e'],
  [/\.(sh|bash|zsh)$/i, FileTerminal, '#22c55e'],
  [/^\.env|\.(conf|ini|cfg|ya?ml|toml|service)$|^(nginx\.conf|Dockerfile|Makefile)$/i, FileCog, '#64748b'],
  [/\.(pem|key|crt|cer|pub)$|^id_(rsa|ed25519|ecdsa)/i, FileLock, '#ef4444'],
  [/\.(js|jsx|ts|tsx|mjs|cjs|php|py|rb|go|rs|java|c|cpp|h|css|scss|html?|vue|svelte|sql|blade\.php)$/i, FileCode2, '#4f8cff'],
  [/\.(md|txt|log|rst)$/i, FileText, '#94a3b8'],
];

export function iconFor(entry) {
  if (entry.type === 'dir') return [Folder, '#4f8cff'];
  if (entry.type === 'link') return entry.targetType === 'broken' ? [Link2Off, '#ef4444'] : entry.targetType === 'dir' ? [FolderSymlink, '#4f8cff'] : [File, '#94a3b8'];
  for (const [re, Icon, color] of EXT_ICONS) if (re.test(entry.name)) return [Icon, color];
  return [File, '#94a3b8'];
}

export function formatDate(sec) {
  if (!sec) return '—';
  const d = new Date(sec * 1000);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', ...(sameYear ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }),
  });
}

// Upload with progress (fetch can't report upload progress).
export function uploadFile(serverId, dir, file, onProgress, admin = false) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `${filesUrl(serverId, 'upload')}?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}${admin ? '&sudo=1' : ''}`;
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(file);
  });
}

export function download(serverId, paths, admin = false) {
  const qs = paths.map((p) => `path=${encodeURIComponent(p)}`).join('&') + (admin ? '&sudo=1' : '');
  const a = document.createElement('a');
  a.href = `${filesUrl(serverId, 'download')}?${qs}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
