# Serverly

A local app for managing any VPS over SSH without typing in a terminal.
It runs only on your computer at `http://localhost:4000` and is not reachable from the network.
Nothing is installed on your servers.

## Run it

```bash
npm install
npm run dev        # development: one port, hot reload
# or
npm run build && npm start   # production build
```

Open http://localhost:4000, create a master password, then add a server (IP, port, username, password or SSH key).

## How it works

One Node.js app (monolith) serves both the React UI and the API:

- `/` → React UI (Vite in dev, `client/dist` in production)
- `/api/*` → Express routes
- `/socket.io` → live stats, terminals, connection status
- `ssh2` → SSH/SFTP connections to your servers

Saved servers are encrypted with AES-256-GCM using a key derived from your master password (scrypt) and stored in `data/vault.json`. Host keys are checked the same way the `ssh` command checks them: trusted on first connect, with a warning if one changes.

```
server/
  index.js            app entry (Express + Vite/static + sockets)
  auth.js             session cookie, localhost-only guard
  storage/vault.js    encrypted server + host-key storage
  ssh/manager.js      connections, exec, OS/tool detection
  ssh/stats.js        CPU / RAM / disk / network / processes
  routes/             REST API
  sockets/            live stats + terminals
client/src/
  App.jsx             lock screen ↔ workspace
  components/         Sidebar, ServerView, Dashboard, Terminal, ServerForm, ui
```

## Roadmap

- [x] Phase 0: setup, layout, theme, master password
- [x] Phase 1: servers, connect, live dashboard, multi-tab terminal
- [x] Phase 2: file manager (SFTP + editor)
- [x] Phase 3: services, logs, sudo support (admin mode)
- [x] Phase 4: Node.js / PM2 tools (apps, logs, new app, one-click deploy)
- [x] Phase 5: Laravel tools (health check, artisan/composer as owner, workers, scheduler, logs, deploy) — not yet tested on a live server
- [x] Phase 6: domains & SSL (Nginx sites, templates, safe apply with rollback, Let's Encrypt) — templates + rollback tested; full flow to be tested on a live server
- [x] Phase 7: databases (MySQL/MariaDB + PostgreSQL: databases, users, browse & SQL, backups, restore, upload) — MySQL plumbing tested locally; PostgreSQL + full flow to be tested on a live server
- [x] Phase 8: maintenance (updates, installers, firewall, cron, reboot) — parsers tested locally; to be tested on a live server
- [x] Redesign: Serverly shell (grouped sidebar, server switcher, Ctrl+K palette, terminal dock, status bar, servers home)
- [x] Deploys v2: preview (incoming commits, dependency/migration/.env flags), smart steps, deploy latest/branch/commit (rollback), history with logs, Deployments section, Connect-a-Git-repo wizard
- [x] Deploys v3: zero-downtime releases (worktrees + shared files + atomic switch), instant rollback, health checks with auto-rollback, turn on/off per app
- [x] Deploy automation: deploy on push (server-side cron watcher, no public endpoint), Slack/Discord/Telegram + desktop notifications, auto runs imported into history
- [ ] Phase 9: desktop app (Electron)

Forgot the master password? Delete `data/` and add your servers again.
