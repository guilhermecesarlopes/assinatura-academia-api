import type { GymMemberRole } from '@assinatura-academia/contracts';
import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação (antes do banco). A gravação foi testada contra o Neon dev (ver o PR).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'test-secret-com-pelo-menos-32-caracteres',
  BETTER_AUTH_URL: 'http://localhost:8787',
};

const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';
const OTHER_GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e10';

const as = (role: SessionUser['role'], gymRole: GymMemberRole | null = null) => {
  const user: SessionUser = { id: `user-${role}`, role, status: 'active' };
  return createApp({
    resolveSession: async () => user,
    gymRoleOf: async (_env, gymId) => (gymId === GYM ? gymRole : null),
  });
};

const call = async (
  app: ReturnType<typeof createApp>,
  method: 'GET' | 'PUT',
  path: string,
  body?: unknown,
) => {
  const res = await app.request(
    path,
    body === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );
  const json: unknown = await res.json();
  const err = ApiErrorSchema.safeParse(json);
  return { status: res.status, code: err.success ? err.data.error.code : null };
};

const day = {
  weekday: 1,
  rules: [
    { startTime: '06:00', endTime: '09:00', capacity: 40 },
    { startTime: '12:00', endTime: '14:00', capacity: 25 },
  ],
};

describe('permissões da capacidade', () => {
  it('sem login: 401', async () => {
    const app = createApp({ resolveSession: async () => null, gymRoleOf: async () => null });
    expect((await call(app, 'GET', `/gyms/${GYM}/capacity`)).status).toBe(401);
  });

  it('atleta não vê nem altera: 403', async () => {
    expect((await call(as('athlete'), 'GET', `/gyms/${GYM}/capacity`)).status).toBe(403);
    expect((await call(as('athlete'), 'PUT', `/gyms/${GYM}/capacity/day`, day)).status).toBe(403);
  });

  it('recepcionista não altera: 403', async () => {
    const app = as('gym_staff', 'receptionist');
    expect((await call(app, 'PUT', `/gyms/${GYM}/capacity/day`, day)).status).toBe(403);
    const res = await call(app, 'PUT', `/gyms/${GYM}/capacity/default`, {
      defaultHourlyCapacity: 10,
    });
    expect(res.status).toBe(403);
  });

  it('gestor de outra academia: 403', async () => {
    const app = as('gym_staff', 'manager');
    expect((await call(app, 'PUT', `/gyms/${OTHER_GYM}/capacity/day`, day)).status).toBe(403);
  });

  it('id inválido: 404 para a equipe, 400 para o admin', async () => {
    expect((await call(as('gym_staff', 'manager'), 'GET', '/gyms/abc/capacity')).status).toBe(404);
    expect((await call(as('admin'), 'GET', '/gyms/abc/capacity')).status).toBe(400);
  });
});

describe('validação da capacidade', () => {
  const app = as('gym_staff', 'owner');
  const put = (path: string, body: unknown) =>
    call(app, 'PUT', `/gyms/${GYM}/capacity${path}`, body);

  it.each([
    [
      'faixas sobrepostas',
      {
        weekday: 1,
        rules: [
          { startTime: '06:00', endTime: '09:00', capacity: 40 },
          { startTime: '08:00', endTime: '10:00', capacity: 20 },
        ],
      },
    ],
    [
      'fim antes do início',
      { weekday: 1, rules: [{ startTime: '10:00', endTime: '09:00', capacity: 5 }] },
    ],
    ['dia da semana 7', { weekday: 7, rules: [] }],
    [
      'horário fora do formato',
      { weekday: 1, rules: [{ startTime: '6h', endTime: '09:00', capacity: 5 }] },
    ],
    [
      'capacidade negativa',
      { weekday: 1, rules: [{ startTime: '06:00', endTime: '09:00', capacity: -1 }] },
    ],
    [
      'capacidade acima de 500',
      { weekday: 1, rules: [{ startTime: '06:00', endTime: '09:00', capacity: 501 }] },
    ],
  ])('dia: 400 com %s', async (_caso, body) => {
    expect(await put('/day', body)).toEqual({ status: 400, code: 'bad_request' });
  });

  it.each([[0], [501], [2.5], ['30']])('padrão: 400 com %s', async (value) => {
    expect(await put('/default', { defaultHourlyCapacity: value })).toEqual({
      status: 400,
      code: 'bad_request',
    });
  });
});
