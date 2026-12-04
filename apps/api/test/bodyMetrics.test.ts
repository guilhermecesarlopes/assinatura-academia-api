import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

// Validação do diário de saúde (antes do banco).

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
const app = (logged: boolean) =>
  createApp({
    resolveSession: async () => (logged ? { id: 'u', role: 'athlete', status: 'active' } : null),
    gymRoleOf: async () => null,
  });
const post = (a: ReturnType<typeof createApp>, body: unknown) =>
  a.request(
    '/me/health-metrics',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );
const ok = { measuredAt: '2026-12-01T08:00:00-03:00', weightKg: 82.4, heightCm: 178 };

describe('diário de saúde', () => {
  it('sem login 401', async () => {
    expect((await post(app(false), ok)).status).toBe(401);
    expect((await app(false).request('/me/health-metrics', {}, env)).status).toBe(401);
  });
  it.each([
    ['peso absurdo', { ...ok, weightKg: 900 }],
    ['altura em metros', { ...ok, heightCm: 1.78 }],
    ['peso com 3 casas', { ...ok, weightKg: 82.123 }],
    ['gordura fora da faixa', { ...ok, bodyFatPct: 90 }],
    ['método sem percentual', { ...ok, bodyFatMethod: 'navy' }],
    ['data sem fuso', { ...ok, measuredAt: '2026-12-01 08:00' }],
  ])('400 com %s', async (_caso, body) => {
    expect((await post(app(true), body)).status).toBe(400);
  });
});
