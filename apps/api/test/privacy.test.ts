import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

// Permissões e validação de consentimentos e exclusão de conta (antes do banco).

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

const app = (logged: boolean) =>
  createApp({
    resolveSession: async () => (logged ? { id: ID, role: 'athlete', status: 'active' } : null),
    gymRoleOf: async () => null,
  });
const send = (a: ReturnType<typeof createApp>, method: string, path: string, body: unknown) =>
  a.request(
    path,
    { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );

describe('LGPD', () => {
  it('sem login: 401', async () => {
    expect((await app(false).request('/me/consents', {}, env)).status).toBe(401);
    expect((await send(app(false), 'DELETE', '/me', { confirm: 'EXCLUIR' })).status).toBe(401);
  });

  it.each([
    ['tipo desconhecido', { kind: 'cookies', version: '2026-12-04', granted: true }],
    ['sem versão', { kind: 'terms', granted: true }],
    ['granted em texto', { kind: 'terms', version: '2026-12-04', granted: 'sim' }],
  ])('consentimento: 400 com %s', async (_caso, body) => {
    expect((await send(app(true), 'POST', '/me/consents', body)).status).toBe(400);
  });

  it('exclusão exige a confirmação digitada', async () => {
    expect((await send(app(true), 'DELETE', '/me', {})).status).toBe(400);
    expect((await send(app(true), 'DELETE', '/me', { confirm: 'excluir' })).status).toBe(400);
  });
});
