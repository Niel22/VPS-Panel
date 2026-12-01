# VPS Panel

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
- [ ] Phase 5: Laravel tools
- [ ] Phase 6: Nginx domains and SSL
- [ ] Phase 7: databases
- [ ] Phase 8: maintenance (updates, installers, firewall, cron)
- [ ] Phase 9: desktop app (Electron)

Forgot the master password? Delete `data/` and add your servers again.
