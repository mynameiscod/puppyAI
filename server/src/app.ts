import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler, type Router } from 'express';
import helmet from 'helmet';
import { PREVIEW_HOSTS } from './providers/meta';
import mongoose from 'mongoose';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { env } from './env';
import { queueReady } from './jobs/queue';
import { blockCrossSite, loadSession } from './middleware/auth';
import { auth } from './routes/auth';
import { api, oauth } from './routes/connections';
import { competitors } from './routes/competitors';
import { control } from './routes/control';
import { drafts, publish } from './routes/drafts';
import { ideas } from './routes/ideas';
import { performance } from './routes/performance';
import { setup } from './routes/setup';

/** Express 4 does not catch a rejected async handler, so wrap every one once here. */
function catchAsync(router: Router): Router {
  for (const layer of (router as any).stack) {
    for (const l of layer.route?.stack ?? []) {
      const handler = l.handle;
      l.handle = (req: any, res: any, next: any) => void Promise.resolve(handler(req, res, next)).catch(next);
    }
  }
  return router;
}

const routers = [['/api/auth', catchAsync(auth)], ['/api/oauth', catchAsync(oauth)], ['/api/setup', catchAsync(setup)], ['/api/competitors', catchAsync(competitors)], ['/api/ideas', catchAsync(ideas)], ['/api/drafts', catchAsync(drafts)], ['/api/publish', catchAsync(publish)], ['/api/ad-control', catchAsync(control)], ['/api', catchAsync(performance)], ['/api', catchAsync(api)]] as const;

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.production) app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:', 'https://tile.openstreetmap.org'], 'frame-src': ["'self'", 'https://ads.openai.com', ...PREVIEW_HOSTS.map((h) => `https://${h}`)], 'upgrade-insecure-requests': env.appUrl.startsWith('https:') ? [] : null } } }));
  // A CSV of CRM leads is the one large body: up to 50,000 rows of short fields.
  const small = express.json({ limit: '100kb' }), large = express.json({ limit: '10mb' });
  app.use(compression(), (req, res, next) => (req.path === '/api/crm/import' ? large : small)(req, res, next), cookieParser());

  // Deploys move visitors to a new version only after this says yes.
  app.get('/api/health', (_req, res, next) => {
    queueReady().then((queue) => {
      const ok = queue && mongoose.connection.readyState === 1;
      res.status(ok ? 200 : 503).json({ ok });
    }).catch(next);
  });
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, blockCrossSite,
    (req, res, next) => void loadSession(req, res, next).catch(next));
  for (const [at, router] of routers) app.use(at, router);
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'Not found.' }));

  const site = path.resolve(process.cwd(), '../client/dist');
  if (env.production && existsSync(site)) {
    app.use(express.static(site, { index: false, maxAge: '1h' }));
    app.get('*', (_req, res) => res.sendFile(path.join(site, 'index.html')));
  }

  const onError: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err?.status >= 400 && err?.status < 500 ? err.status : 500;
    // The path only: an OAuth query string holds a login code.
    if (status === 500) console.error(`[api] ${req.method} ${req.path}`, err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong. Please try again.' : 'That request was not valid.' });
  };
  app.use(onError);
  return app;
}
