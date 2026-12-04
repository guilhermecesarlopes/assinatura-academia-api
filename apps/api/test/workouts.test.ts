import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { streakDays } from '../src/services/workouts';

describe('sequência de dias com treino', () => {
  const days = (...d: string[]) => new Set(d);
  it('conta até hoje', () => {
    expect(streakDays(days('2026-12-02', '2026-12-03', '2026-12-04'), '2026-12-04')).toBe(3);
  });
  it('se ainda não treinou hoje, conta até ontem', () => {
    expect(streakDays(days('2026-12-02', '2026-12-03'), '2026-12-04')).toBe(2);
  });
  it('quebra com um dia sem treino', () => {
    expect(streakDays(days('2026-12-01', '2026-12-03', '2026-12-04'), '2026-12-04')).toBe(2);
    expect(streakDays(days('2026-12-01'), '2026-12-04')).toBe(0);
  });
  it('atravessa a virada do mês e do ano', () => {
    expect(streakDays(days('2025-12-31', '2026-01-01'), '2026-01-01')).toBe(2);
    expect(streakDays(days('2026-02-28', '2026-03-01'), '2026-03-01')).toBe(2);
  });
});

describe('rotas de treino', () => {
  const env = {
    DATABASE_URL: 'postgresql://test',
    APP_VERSION: 'test',
    ALLOWED_ORIGIN: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'test-secret-com-pelo-menos-32-caracteres',
    BETTER_AUTH_URL: 'http://localhost:8787',
  };
  const app = (logged: boolean) =>
    createApp({
      resolveSession: async () => (logged ? { id: 'u', role: 'athlete', status: 'active' } : null),
      gymRoleOf: async () => null,
    });
  const post = (a: ReturnType<typeof createApp>, body: unknown) =>
    a.request(
      '/me/workouts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      env,
    );

  it('sem login: 401', async () => {
    expect((await app(false).request('/me/workouts', {}, env)).status).toBe(401);
  });
  it('cursor e limite inválidos: 400', async () => {
    expect((await app(true).request('/me/workouts?cursor=xx', {}, env)).status).toBe(400);
    expect((await app(true).request('/me/workouts?limit=500', {}, env)).status).toBe(400);
  });
  it.each([
    ['sem data', { durationMin: 30 }],
    ['duração zero', { startedAt: '2026-12-01T10:00:00Z', durationMin: 0 }],
    ['data sem fuso', { startedAt: '2026-12-01 10:00', durationMin: 30 }],
  ])('lançamento manual 400 com %s', async (_caso, body) => {
    expect((await post(app(true), body)).status).toBe(400);
  });
  it('treino no futuro: 400 sem tocar no banco', async () => {
    const res = await post(app(true), { startedAt: '2099-01-01T10:00:00Z', durationMin: 30 });
    expect(res.status).toBe(400);
  });
});
