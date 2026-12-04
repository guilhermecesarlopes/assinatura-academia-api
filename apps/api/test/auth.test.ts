import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps, Env, SessionUser } from '../src/env';
import { requireGymRole, requireRole } from '../src/middleware/auth';
import { errorHandler } from '../src/middleware/error';

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'test-secret-com-pelo-menos-32-caracteres',
  BETTER_AUTH_URL: 'http://localhost:8787',
};

const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';
const OTHER_GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e10';

const user = (
  role: SessionUser['role'],
  status: SessionUser['status'] = 'active',
): SessionUser => ({
  id: `user-${role}`,
  role,
  status,
});

// App mínimo com as rotas protegidas e dependências em memória (sem banco).
function appWith(session: SessionUser | null) {
  const deps: Deps = {
    resolveSession: async () => session,
    gymRoleOf: async (_env, gymId, userId) =>
      gymId === GYM && userId === 'user-gym_staff' ? 'receptionist' : null,
    appmax: () => null,
  };
  return new Hono<Env>()
    .use(
      '*',
      createMiddleware<Env>(async (c, next) => {
        c.set('deps', deps);
        await next();
      }),
    )
    .get('/admin/ping', requireRole('admin'), (c) => c.text('ok'))
    .get('/gym/:gymId/queue', requireGymRole('owner', 'manager', 'receptionist'), (c) =>
      c.text('ok'),
    )
    .get('/gym/:gymId/capacity', requireGymRole('owner', 'manager'), (c) => c.text('ok'))
    .onError(errorHandler);
}

async function errorCode(res: Response): Promise<string> {
  const parsed = ApiErrorSchema.safeParse(await res.json());
  return parsed.success ? parsed.data.error.code : 'formato-invalido';
}

describe('GET /me', () => {
  it('sem sessão devolve 401 no formato de erro', async () => {
    const app = createApp({ resolveSession: async () => null });
    const res = await app.request('/me', {}, env);
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe('unauthorized');
  });

  it('conta bloqueada devolve 403', async () => {
    const app = createApp({ resolveSession: async () => user('athlete', 'blocked') });
    const res = await app.request('/me', {}, env);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('forbidden');
  });
});

describe('controle de acesso por papel', () => {
  it.each([
    ['sem sessão', null, 401],
    ['atleta', user('athlete'), 403],
    ['academia', user('gym_staff'), 403],
    ['admin bloqueado', user('admin', 'blocked'), 403],
    ['admin', user('admin'), 200],
  ])('rota de admin: %s → %i', async (_name, session, status) => {
    const res = await appWith(session).request('/admin/ping', {}, env);
    expect(res.status).toBe(status);
  });
});

describe('controle de acesso por academia', () => {
  it('recepcionista acessa a fila da própria academia', async () => {
    const res = await appWith(user('gym_staff')).request(`/gym/${GYM}/queue`, {}, env);
    expect(res.status).toBe(200);
  });

  it('recepcionista não acessa outra academia', async () => {
    const res = await appWith(user('gym_staff')).request(`/gym/${OTHER_GYM}/queue`, {}, env);
    expect(res.status).toBe(403);
  });

  it('recepcionista não altera a capacidade (só dono e gestor)', async () => {
    const res = await appWith(user('gym_staff')).request(`/gym/${GYM}/capacity`, {}, env);
    expect(res.status).toBe(403);
  });

  it('atleta não acessa rotas de academia', async () => {
    const res = await appWith(user('athlete')).request(`/gym/${GYM}/queue`, {}, env);
    expect(res.status).toBe(403);
  });

  it('admin acessa qualquer academia (suporte)', async () => {
    const res = await appWith(user('admin')).request(`/gym/${OTHER_GYM}/capacity`, {}, env);
    expect(res.status).toBe(200);
  });

  it('id de academia inválido devolve 404', async () => {
    const res = await appWith(user('gym_staff')).request('/gym/nao-e-uuid/queue', {}, env);
    expect(res.status).toBe(404);
  });
});
