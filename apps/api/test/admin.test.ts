import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação das rotas do admin (antes do banco).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'test-secret-com-pelo-menos-32-caracteres',
  BETTER_AUTH_URL: 'http://localhost:8787',
  APPMAX_AUTH_URL: 'https://auth.sandboxappmax.com.br',
  APPMAX_API_URL: 'https://api.sandboxappmax.com.br',
};
const CATEGORY = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';

const as = (role: SessionUser['role'] | null) =>
  createApp({
    resolveSession: async () => (role ? { id: 'u', role, status: 'active' } : null),
    gymRoleOf: async () => 'owner',
  });

const post = async (app: ReturnType<typeof createApp>, body: unknown) => {
  const res = await app.request(
    '/admin/payout-rules',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );
  const err = ApiErrorSchema.safeParse(await res.json());
  return { status: res.status, message: err.success ? err.data.error.message : null };
};

describe('regras de repasse (admin)', () => {
  it('sem login 401; atleta e equipe 403', async () => {
    const body = { categoryId: CATEGORY, amountPerCheckinCents: 1500, effectiveFrom: '2099-01-01' };
    expect((await post(as(null), body)).status).toBe(401);
    expect((await post(as('athlete'), body)).status).toBe(403);
    expect((await post(as('gym_staff'), body)).status).toBe(403);
    expect((await as('gym_staff').request('/admin/payout-rules', {}, env)).status).toBe(403);
  });

  it.each([
    [
      'valor negativo',
      { categoryId: CATEGORY, amountPerCheckinCents: -1, effectiveFrom: '2099-01-01' },
    ],
    [
      'valor fracionado',
      { categoryId: CATEGORY, amountPerCheckinCents: 10.5, effectiveFrom: '2099-01-01' },
    ],
    [
      'data inválida',
      { categoryId: CATEGORY, amountPerCheckinCents: 100, effectiveFrom: '01/01/2099' },
    ],
    [
      'categoria inválida',
      { categoryId: 'x', amountPerCheckinCents: 100, effectiveFrom: '2099-01-01' },
    ],
  ])('400 com %s', async (_caso, body) => {
    expect((await post(as('admin'), body)).status).toBe(400);
  });

  it('vigência no passado: 400 sem tocar no banco', async () => {
    const res = await post(as('admin'), {
      categoryId: CATEGORY,
      amountPerCheckinCents: 100,
      effectiveFrom: '2020-01-01',
    });
    expect(res).toEqual({
      status: 400,
      message: 'effectiveFrom: a vigência não pode ser no passado',
    });
  });
});

describe('auditoria (admin)', () => {
  const get = (role: SessionUser['role'] | null, query = '') =>
    as(role).request(`/admin/audit-logs${query}`, {}, env);
  it('sem login 401; atleta e equipe 403', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get('athlete')).status).toBe(403);
    expect((await get('gym_staff')).status).toBe(403);
  });
  it.each(['?action=DROP%20TABLE', '?entity=Gym', '?entityId=1', '?limit=500'])(
    'filtro inválido %s: 400',
    async (query) => {
      expect((await get('admin', query)).status).toBe(400);
    },
  );
});
