import type { GymMemberRole } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';

// Permissões e validação do perfil da academia (antes do banco). A gravação foi testada contra
// o Neon dev (ver o PR).

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:8787',
};

const GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';
const OTHER_GYM = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e10';

const as = (role: SessionUser['role'] | null, gymRole: GymMemberRole | null = null) =>
  createApp({
    resolveSession: async () => (role ? { id: `user-${role}`, role, status: 'active' } : null),
    gymRoleOf: async (_env, gymId) => (gymId === GYM ? gymRole : null),
  });

const call = async (
  app: ReturnType<typeof createApp>,
  method: 'GET' | 'PATCH',
  path: string,
  body?: unknown,
) =>
  (
    await app.request(
      path,
      body === undefined
        ? { method }
        : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      env,
    )
  ).status;

describe('perfil da academia', () => {
  it('sem login 401; atleta 403; equipe de outra academia 403', async () => {
    expect(await call(as(null), 'GET', `/gyms/${GYM}/profile`)).toBe(401);
    expect(await call(as('athlete'), 'GET', `/gyms/${GYM}/profile`)).toBe(403);
    expect(await call(as('gym_staff', 'owner'), 'GET', `/gyms/${OTHER_GYM}/profile`)).toBe(403);
  });

  it('recepcionista não altera: 403', async () => {
    expect(
      await call(as('gym_staff', 'receptionist'), 'PATCH', `/gyms/${GYM}/profile`, {
        name: 'Nova',
      }),
    ).toBe(403);
  });

  it.each([
    ['corpo vazio', {}],
    ['endereço não muda por aqui', { addressLine: 'Rua X, 1' }],
    ['localização não muda por aqui', { latitude: -23.5 }],
    ['nome curto', { name: 'A' }],
    ['telefone com letras', { phone: '11abc' }],
    ['raio fora da faixa', { checkinRadiusM: 5000 }],
    ['sem modalidades', { modalityIds: [] }],
    ['modalidade com id inválido', { modalityIds: ['x'] }],
  ])('400: %s', async (_caso, body) => {
    expect(await call(as('gym_staff', 'owner'), 'PATCH', `/gyms/${GYM}/profile`, body)).toBe(400);
  });
});
