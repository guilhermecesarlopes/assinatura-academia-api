import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import { createAuth, defaultDeps } from './auth';
import type { Deps, Env } from './env';
import { errorHandler } from './middleware/error';
import { requestLog } from './middleware/requestLog';
import { admin } from './routes/admin';
import { catalog } from './routes/catalog';
import { checkins } from './routes/checkins';
import { gymCapacity } from './routes/gymCapacity';
import { gymCheckins } from './routes/gymCheckins';
import { gymPayoutsRoutes } from './routes/gymPayouts';
import { gymPhotosPublic } from './routes/gymPhotos';
import { gymPhotosTeam, gymProfile } from './routes/gymProfile';
import { gymTeam } from './routes/gymTeam';
import { gyms } from './routes/gyms';
import { health } from './routes/health';
import { me } from './routes/me';
import { credits, payments, subscriptionsRoutes } from './routes/payments';
import { webhooks } from './routes/webhooks';

export function createApp(overrides: Partial<Deps> = {}) {
  const deps: Deps = { ...defaultDeps, ...overrides };
  const app = new Hono<Env>();

  app.use('*', requestLog);
  app.use('*', secureHeaders());
  app.use('*', (c, next) => cors({ origin: c.env.ALLOWED_ORIGIN, credentials: true })(c, next));
  app.use(
    '*',
    createMiddleware<Env>(async (c, next) => {
      c.set('deps', deps);
      await next();
    }),
  );

  // Cadastro, login, logout, sessão e OAuth (Better Auth).
  app.on(['GET', 'POST'], '/auth/*', (c) => createAuth(c.env).handler(c.req.raw));

  app.route('/health', health);
  app.route('/me/credits', credits);
  app.route('/me', me);
  app.route('/payments', payments);
  app.route('/subscriptions', subscriptionsRoutes);
  app.route('/webhooks', webhooks);
  app.route('/', catalog);
  app.route('/admin', admin);
  app.route('/checkins', checkins);
  app.route('/gyms/:gymId/capacity', gymCapacity);
  app.route('/gyms/:gymId/checkins', gymCheckins);
  app.route('/gyms/:gymId/payouts', gymPayoutsRoutes);
  app.route('/gyms/:gymId/members', gymTeam);
  app.route('/gyms/:gymId/profile', gymProfile);
  app.route('/gyms/:gymId/photos', gymPhotosTeam);
  app.route('/gyms', gyms);
  app.route('/gym-photos', gymPhotosPublic);

  app.notFound((c) =>
    c.json({ error: { code: 'not_found', message: 'Rota não encontrada' } }, 404),
  );
  app.onError(errorHandler);
  return app;
}
