import { Cog, Database, Feather, FolderOpen, Globe, Hexagon, LayoutDashboard, Rocket, ScrollText, Wrench } from 'lucide-react';

export const BRAND = 'Serverly';

// Server sections, grouped like the sidebar shows them.
export const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, group: null, desc: 'Live health of this server' },
  { id: 'deployments', label: 'Deployments', icon: Rocket, group: 'Apps', desc: 'Preview, deploy and roll back every app' },
  { id: 'node', label: 'Node.js', icon: Hexagon, group: 'Apps', desc: 'PM2 apps, logs and one-click deploys' },
  { id: 'laravel', label: 'Laravel', icon: Feather, group: 'Apps', desc: 'Artisan, queues, scheduler and deploys' },
  { id: 'domains', label: 'Domains & SSL', icon: Globe, group: 'Web & data', desc: 'Nginx sites and free HTTPS certificates' },
  { id: 'databases', label: 'Databases', icon: Database, group: 'Web & data', desc: 'MySQL/MariaDB and PostgreSQL' },
  { id: 'files', label: 'Files', icon: FolderOpen, group: 'System', desc: 'Browse, edit, upload and download files' },
  { id: 'services', label: 'Services', icon: Cog, group: 'System', desc: 'Start, stop and inspect systemd services' },
  { id: 'logs', label: 'Logs', icon: ScrollText, group: 'System', desc: 'Live system and app logs' },
  { id: 'maintenance', label: 'Maintenance', icon: Wrench, group: 'System', desc: 'Updates, software, firewall, cron and restart' },
];

export const sectionById = (id) => SECTIONS.find((s) => s.id === id) || SECTIONS[0];

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl';

// Tiny app-wide event bus (open palette, toggle terminal, etc.)
export const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
