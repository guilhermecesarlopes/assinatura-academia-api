import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação da liquidação de repasses (antes do banco).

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
const ID = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';

const as = (
  role: SessionUser['role'] | null,
  gymRole: 'owner' | 'manager' | 'receptionist' | null = null,
) =>
  createApp({
    resolveSession: async () => (role ? { id: ID, role, status: 'active' } : null),
    gymRoleOf: async () => gymRole,
  });

const call = (app: ReturnType<typeof createApp>, method: string, path: string, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );

describe('repasses (admin)', () => {
  it('sem login 401; atleta e equipe 403', async () => {
    const body = { periodEnd: '2026-01-31' };
    expect((await call(as(null), 'POST', '/admin/payouts/close', body)).status).toBe(401);
    expect((await call(as('athlete'), 'POST', '/admin/payouts/close', body)).status).toBe(403);
    expect((await call(as('gym_staff'), 'GET', '/admin/payouts')).status).toBe(403);
  });

  it('fechamento: data inválida 400; dia que não acabou 400', async () => {
    const admin = as('admin');
    expect(
      (await call(admin, 'POST', '/admin/payouts/close', { periodEnd: '31/01/2026' })).status,
    ).toBe(400);
    const res = await call(admin, 'POST', '/admin/payouts/close', { periodEnd: '2999-01-01' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { message: expect.stringContaining('periodEnd') },
    });
  });

  it('pagar exige comprovante; falha exige motivo; id inválido', async () => {
    const admin = as('admin');
    expect((await call(admin, 'POST', `/admin/payouts/${ID}/paid`, {})).status).toBe(400);
    expect(
      (await call(admin, 'POST', `/admin/payouts/${ID}/paid`, { reference: 'ab' })).status,
    ).toBe(400);
    expect((await call(admin, 'POST', `/admin/payouts/${ID}/failed`, { reason: '' })).status).toBe(
      400,
    );
    expect((await call(admin, 'GET', '/admin/payouts/nao-e-uuid')).status).toBe(400);
    expect((await call(admin, 'GET', '/admin/payouts?status=pago')).status).toBe(400);
  });
});

describe('extrato de repasses da academia', () => {
  it('recepcionista e quem não é da academia: 403', async () => {
    const path = `/gyms/${ID}/payouts`;
    expect((await call(as(null), 'GET', path)).status).toBe(401);
    expect((await call(as('gym_staff', 'receptionist'), 'GET', path)).status).toBe(403);
    expect((await call(as('gym_staff', null), 'GET', path)).status).toBe(403);
  });
  it('cursor inválido: 400', async () => {
    const res = await call(as('gym_staff', 'owner'), 'GET', `/gyms/${ID}/payouts?cursor=xyz`);
    expect(res.status).toBe(400);
  });
});
