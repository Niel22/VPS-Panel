// VPS Panel: one Node app that serves both the React UI and the API.
// Development: Vite runs inside Express (hot reload, one port).
// Production:  Express serves the built files from client/dist.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { localOnly, requireAuth } from './auth.js';
import authRoutes from './routes/auth.js';
import serverRoutes from './routes/servers.js';
import fileRoutes from './routes/files.js';
import systemRoutes from './routes/system.js';
import nodeRoutes from './routes/node.js';
import laravelRoutes from './routes/laravel.js';
import domainRoutes from './routes/domains.js';
import dbRoutes from './routes/db.js';
import maintRoutes from './routes/maintenance.js';
import deployRoutes from './routes/deploy.js';
import releaseRoutes from './routes/releases.js';
import autodeployRoutes from './routes/autodeploy.js';
import { attachSockets } from './sockets/index.js';
import { disconnectAll } from './ssh/manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 4000;
const HOST = '127.0.0.1'; // local machine only: never reachable from the network
const isProd = process.env.NODE_ENV === 'production';

const app = express();
const httpServer = http.createServer(app);

app.disable('x-powered-by');
app.use(localOnly);
app.use(express.json({ limit: '12mb' })); // editor saves up to ~5 MB files

app.use('/api/auth', authRoutes);
app.use('/api/servers/:id/files', requireAuth, fileRoutes);
app.use('/api/servers/:id', requireAuth, systemRoutes);
app.use('/api/servers/:id', requireAuth, nodeRoutes);
app.use('/api/servers/:id', requireAuth, laravelRoutes);
app.use('/api/servers/:id', requireAuth, domainRoutes);
app.use('/api/servers/:id', requireAuth, dbRoutes);
app.use('/api/servers/:id', requireAuth, maintRoutes);
app.use('/api/servers/:id', requireAuth, deployRoutes);
app.use('/api/servers/:id', requireAuth, releaseRoutes);
app.use('/api/servers/:id', requireAuth, autodeployRoutes);
app.use('/api/servers', requireAuth, serverRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Errors thrown in routes -> JSON
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Server error', code: err.code ?? null, names: err.names, props: err.props });
});

attachSockets(httpServer);

if (isProd) {
  const dist = path.join(ROOT, 'client', 'dist');
  if (!fs.existsSync(dist)) {
    console.error('client/dist not found. Run `npm run build` first.');
    process.exit(1);
  }
  app.use(express.static(dist));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: path.join(ROOT, 'vite.config.js'),
    server: { middlewareMode: true, hmr: { server: httpServer } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

httpServer.listen(PORT, HOST, () => {
  console.log(`\n  Serverly running at http://localhost:${PORT}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    disconnectAll();
    process.exit(0);
  });
}
