import type { GymMemberRole } from '@assinatura-academia/contracts';
import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação (antes do banco). As gravações foram testadas contra o Neon dev (ver o PR).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:8787',
};

const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';
const OTHER_GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e10';
const CHECKIN = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e11';

const as = (role: SessionUser['role'] | null, gymRole: GymMemberRole | null = null) =>
  createApp({
    resolveSession: async () => (role ? { id: `user-${role}`, role, status: 'active' } : null),
    gymRoleOf: async (_env, gymId) => (gymId === GYM ? gymRole : null),
  });

const call = async (
  app: ReturnType<typeof createApp>,
  method: 'GET' | 'POST',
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
  const err = ApiErrorSchema.safeParse(await res.json());
  return { status: res.status, code: err.success ? err.data.error.code : null };
};

const valid = { gymId: GYM, latitude: -23.55, longitude: -46.63, accuracyM: 10 };

describe('check-in do atleta', () => {
  it('sem login: 401', async () => {
    expect((await call(as(null), 'POST', '/checkins', valid)).status).toBe(401);
    expect((await call(as(null), 'GET', `/checkins/${CHECKIN}`)).status).toBe(401);
  });

  it('só atleta faz check-in: 403', async () => {
    expect((await call(as('gym_staff', 'receptionist'), 'POST', '/checkins', valid)).status).toBe(
      403,
    );
    expect((await call(as('admin'), 'POST', '/checkins', valid)).status).toBe(403);
  });

  it.each([
    ['sem academia', { ...valid, gymId: undefined }],
    ['academia inválida', { ...valid, gymId: 'abc' }],
    ['latitude fora', { ...valid, latitude: 91 }],
    ['precisão negativa', { ...valid, accuracyM: -1 }],
    ['precisão fracionada', { ...valid, accuracyM: 10.5 }],
    ['mock não booleano', { ...valid, isMockLocation: 'sim' }],
  ])('400 com %s', async (_caso, body) => {
    expect(await call(as('athlete'), 'POST', '/checkins', body)).toEqual({
      status: 400,
      code: 'bad_request',
    });
  });

  it('check-in de hoje só para atleta (não confunde /current com id)', async () => {
    expect((await call(as(null), 'GET', '/checkins/current')).status).toBe(401);
    expect((await call(as('admin'), 'GET', '/checkins/current')).status).toBe(403);
  });

  it('id inválido: 400', async () => {
    expect((await call(as('athlete'), 'GET', '/checkins/abc')).status).toBe(400);
    expect((await call(as('athlete'), 'POST', '/checkins/abc/cancel')).status).toBe(400);
  });
});

describe('recepção', () => {
  const queue = `/gyms/${GYM}/checkins/queue`;
  const reject = `/gyms/${GYM}/checkins/${CHECKIN}/reject`;

  it('sem login: 401', async () => {
    expect((await call(as(null), 'GET', queue)).status).toBe(401);
  });

  it('atleta e equipe de outra academia: 403', async () => {
    expect((await call(as('athlete'), 'GET', queue)).status).toBe(403);
    expect(
      (await call(as('athlete'), 'POST', `/gyms/${GYM}/checkins/${CHECKIN}/confirm`)).status,
    ).toBe(403);
    const other = as('gym_staff', 'owner');
    expect((await call(other, 'GET', `/gyms/${OTHER_GYM}/checkins/queue`)).status).toBe(403);
  });

  it.each([[{}], [{ reason: 'ab' }], [{ reason: 'x'.repeat(201) }]])(
    'recusa sem motivo válido: 400 (%o)',
    async (body) => {
      expect(await call(as('gym_staff', 'receptionist'), 'POST', reject, body)).toEqual({
        status: 400,
        code: 'bad_request',
      });
    },
  );

  it('check-in com id inválido: 400', async () => {
    const res = await call(
      as('gym_staff', 'receptionist'),
      'POST',
      `/gyms/${GYM}/checkins/abc/confirm`,
    );
    expect(res.status).toBe(400);
  });
});
