import type { GymMemberRole } from '@assinatura-academia/contracts';
import { MAX_GYM_PHOTO_BYTES } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';
import { sniffImageType } from '../src/services/gymPhotos';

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

describe('fotos da academia', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const upload = (app: ReturnType<typeof createApp>, body: Uint8Array, headers = {}) =>
    app.request(`/gyms/${GYM}/photos`, { method: 'POST', body, headers }, env);

  it('reconhece o formato pelos bytes, não pelo nome', () => {
    expect(sniffImageType(jpeg)).toBe('image/jpeg');
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      'image/png',
    );
    const webp = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
    expect(sniffImageType(webp)).toBe('image/webp');
    expect(sniffImageType(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode('GIF89a'))).toBeNull();
  });

  it('só dono e gestor enviam e removem', async () => {
    expect((await upload(as(null), jpeg)).status).toBe(401);
    expect((await upload(as('athlete'), jpeg)).status).toBe(403);
    expect((await upload(as('gym_staff', 'receptionist'), jpeg)).status).toBe(403);
    const del = await as('gym_staff', 'receptionist').request(
      `/gyms/${GYM}/photos/${OTHER_GYM}`,
      { method: 'DELETE' },
      env,
    );
    expect(del.status).toBe(403);
  });

  it('recusa arquivo que não é imagem (415), vazio (415) e grande demais (413)', async () => {
    const owner = as('gym_staff', 'owner');
    expect((await upload(owner, new TextEncoder().encode('%PDF-1.7'))).status).toBe(415);
    expect((await upload(owner, new Uint8Array())).status).toBe(415);
    const big = new Uint8Array(MAX_GYM_PHOTO_BYTES + 1);
    big.set(jpeg);
    expect((await upload(owner, big)).status).toBe(413);
  });

  it('marcar fachada: só dono e gestor; id inválido 400', async () => {
    const facade = (app: ReturnType<typeof createApp>, photoId = OTHER_GYM) =>
      app.request(`/gyms/${GYM}/photos/${photoId}/facade`, { method: 'PUT' }, env);
    expect((await facade(as(null))).status).toBe(401);
    expect((await facade(as('athlete'))).status).toBe(403);
    expect((await facade(as('gym_staff', 'receptionist'))).status).toBe(403);
    expect((await facade(as('gym_staff', 'owner'), 'x')).status).toBe(400);
  });

  it('sem bucket configurado: 503', async () => {
    expect((await upload(as('gym_staff', 'owner'), jpeg)).status).toBe(503);
  });

  it('foto pública: id inválido 400', async () => {
    expect((await as(null).request('/gym-photos/x', {}, env)).status).toBe(400);
  });
});
