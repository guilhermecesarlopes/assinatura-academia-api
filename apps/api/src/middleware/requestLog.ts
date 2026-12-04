import { createMiddleware } from 'hono/factory';
import type { Env } from '../env';
import { log } from '../services/log';

// Uma linha por requisição: método, rota (padrão, sem ids), status, duração e id da requisição.
// O id volta no cabeçalho x-request-id para o suporte achar o log a partir do relato do usuário.
export const requestLog = createMiddleware<Env>(async (c, next) => {
  const started = Date.now();
  const requestId = c.req.header('cf-ray') ?? crypto.randomUUID();
  c.set('requestId', requestId);
  await next();
  c.header('x-request-id', requestId);
  const status = c.res.status;
  log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'http.request', {
    requestId,
    method: c.req.method,
    route: c.req.routePath,
    status,
    durationMs: Date.now() - started,
  });
});
