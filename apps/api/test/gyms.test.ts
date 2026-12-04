import { ApiErrorSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Só o que acontece antes do banco: autenticação e validação de entrada.
// A consulta em si foi testada contra o Neon dev (ver o PR).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'test-secret-com-pelo-menos-32-caracteres',
  BETTER_AUTH_URL: 'http://localhost:8787',
};

const athlete: SessionUser = { id: 'user-athlete', role: 'athlete', status: 'active' };
const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';

const request = async (path: string, session: SessionUser | null = athlete) => {
  const app = createApp({ resolveSession: async () => session, gymRoleOf: async () => null });
  const res = await app.request(path, {}, env);
  return { status: res.status, body: ApiErrorSchema.safeParse(await res.json()) };
};

describe('GET /gyms', () => {
  it('exige login', async () => {
    const r = await request('/gyms?lat=-23.56&lng=-46.69', null);
    expect(r.status).toBe(401);
  });

  it.each([
    ['sem posição', '/gyms'],
    ['latitude fora do intervalo', '/gyms?lat=-91&lng=-46.69'],
    ['raio grande demais', '/gyms?lat=-23.56&lng=-46.69&radiusKm=100'],
    ['categoria que não é uuid', '/gyms?lat=-23.56&lng=-46.69&categoryId=ouro'],
    ['limite acima do máximo', '/gyms?lat=-23.56&lng=-46.69&limit=500'],
    ['cursor adulterado', '/gyms?lat=-23.56&lng=-46.69&cursor=lixo'],
  ])('400 com %s', async (_caso, path) => {
    const r = await request(path);
    expect(r.status).toBe(400);
    expect(r.body.success && r.body.data.error.code).toBe('bad_request');
  });

  it('mensagem de validação em português, com o campo', async () => {
    const r = await request('/gyms?lat=-91&lng=-46.69');
    expect(r.body.success && r.body.data.error.message).toMatch(/^lat: .*esperava/);
  });
});

describe('GET /gyms/:gymId', () => {
  it('exige login', async () => {
    expect((await request(`/gyms/${GYM}?lat=-23.56&lng=-46.69`, null)).status).toBe(401);
  });

  it('400 com id que não é uuid', async () => {
    expect((await request('/gyms/abc?lat=-23.56&lng=-46.69')).status).toBe(400);
  });

  it('400 sem a posição do atleta', async () => {
    expect((await request(`/gyms/${GYM}`)).status).toBe(400);
  });
});
