import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação das rotas do admin (antes do banco).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:8787',
  APPMAX_AUTH_URL: 'https://auth.sandboxappmax.com.br',
  APPMAX_API_URL: 'https://api.sandboxappmax.com.br',
  APPMAX_SCRIPT_URL: 'https://scripts.sandboxappmax.com.br/appmax.min.js',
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

describe('atletas (admin)', () => {
  const req = (app: ReturnType<typeof createApp>, path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
      env,
    );

  it('só admin: sem login 401; atleta e equipe 403', async () => {
    expect((await req(as(null), '/admin/athletes')).status).toBe(401);
    expect((await req(as('athlete'), '/admin/athletes')).status).toBe(403);
    expect((await req(as('gym_staff'), `/admin/athletes/${CATEGORY}`)).status).toBe(403);
    expect(
      (await req(as('athlete'), `/admin/athletes/${CATEGORY}/block`, { reason: 'motivo' })).status,
    ).toBe(403);
  });

  it('valida busca, id e motivo antes do banco', async () => {
    const admin = as('admin');
    expect((await req(admin, '/admin/athletes?q=a')).status).toBe(400);
    expect((await req(admin, '/admin/athletes?status=deleted')).status).toBe(400);
    expect((await req(admin, '/admin/athletes/x')).status).toBe(400);
    expect((await req(admin, `/admin/athletes/${CATEGORY}/block`, { reason: 'x' })).status).toBe(
      400,
    );
    expect((await req(admin, `/admin/athletes/${CATEGORY}/block`, {})).status).toBe(400);
  });
});

describe('catálogo (admin)', () => {
  const send = (
    app: ReturnType<typeof createApp>,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ) =>
    app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env,
    );
  const plan = { categoryId: CATEGORY, name: 'Prata', priceCents: 12990, interval: 'monthly' };

  it('só admin: sem login 401; atleta e equipe 403', async () => {
    expect((await send(as(null), 'GET', '/admin/plans')).status).toBe(401);
    expect((await send(as('athlete'), 'POST', '/admin/plans', plan)).status).toBe(403);
    expect(
      (await send(as('gym_staff'), 'PATCH', `/admin/categories/${CATEGORY}`, { name: 'Ouro' }))
        .status,
    ).toBe(403);
  });

  it.each([
    ['preço do plano não muda', 'PATCH', `/admin/plans/${CATEGORY}`, { priceCents: 9990 }],
    ['categoria do plano não muda', 'PATCH', `/admin/plans/${CATEGORY}`, { categoryId: CATEGORY }],
    ['plano sem alteração', 'PATCH', `/admin/plans/${CATEGORY}`, {}],
    ['plano com id inválido', 'PATCH', '/admin/plans/x', { active: false }],
    ['plano de R$ 0,50', 'POST', '/admin/plans', { ...plan, priceCents: 50 }],
    ['plano com centavos fracionados', 'POST', '/admin/plans', { ...plan, priceCents: 99.5 }],
    ['plano com intervalo inválido', 'POST', '/admin/plans', { ...plan, interval: 'weekly' }],
    ['nível da categoria não muda', 'PATCH', `/admin/categories/${CATEGORY}`, { rank: 2 }],
    ['categoria sem nome', 'POST', '/admin/categories', { rank: 4, singleCheckinPriceCents: 100 }],
    [
      'avulso acima do teto',
      'PATCH',
      `/admin/categories/${CATEGORY}`,
      { singleCheckinPriceCents: 1_000_001 },
    ],
  ] as const)('400: %s', async (_caso, method, path, body) => {
    expect((await send(as('admin'), method, path, body)).status).toBe(400);
  });
});
