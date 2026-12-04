import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

// Permissões e validação da equipe da academia (antes do banco).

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
const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';
const path = `/gyms/${GYM}/members`;

const as = (gymRole: 'owner' | 'manager' | 'receptionist' | null, logged = true) =>
  createApp({
    resolveSession: async () => (logged ? { id: GYM, role: 'gym_staff', status: 'active' } : null),
    gymRoleOf: async () => gymRole,
  });

const add = (app: ReturnType<typeof createApp>, body: unknown) =>
  app.request(
    path,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );

describe('equipe da academia', () => {
  it('sem login 401; recepcionista e quem não é da academia 403', async () => {
    expect((await as(null, false).request(path, {}, env)).status).toBe(401);
    expect((await as('receptionist').request(path, {}, env)).status).toBe(403);
    expect((await as(null).request(path, {}, env)).status).toBe(403);
  });

  it('gestor não adiciona gestor', async () => {
    const res = await add(as('manager'), { email: 'a@b.com', role: 'manager' });
    expect(res.status).toBe(403);
  });

  it.each([
    ['e-mail inválido', { email: 'nao-e-email', role: 'receptionist' }],
    ['papel de dono', { email: 'a@b.com', role: 'owner' }],
    ['sem papel', { email: 'a@b.com' }],
  ])('400 com %s', async (_caso, body) => {
    expect((await add(as('owner'), body)).status).toBe(400);
  });

  it('id de membro inválido: 400', async () => {
    const res = await as('owner').request(`${path}/xyz`, { method: 'DELETE' }, env);
    expect(res.status).toBe(400);
  });
});
