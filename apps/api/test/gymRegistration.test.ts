import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { SessionUser } from '../src/env';
import { maskAccount, slugify } from '../src/services/gymRegistration';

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
const as = (role: SessionUser['role'] | null) =>
  createApp({
    resolveSession: async () => (role ? { id: 'u', role, status: 'active' } : null),
    gymRoleOf: async () => null,
  });
const send = (app: ReturnType<typeof createApp>, method: string, path: string, body?: unknown) =>
  app.request(
    path,
    body === undefined
      ? { method }
      : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    env,
  );

const valid = {
  name: 'Academia Força',
  legalName: 'Força Fitness LTDA',
  cnpj: '12345678000199',
  phone: '11999999999',
  addressLine: 'Rua A, 100',
  city: 'São Paulo',
  state: 'SP',
  postalCode: '05422000',
  latitude: -23.56,
  longitude: -46.69,
  requestedCategoryId: ID,
  modalityIds: [ID],
  defaultHourlyCapacity: 30,
  bankAccount: {
    holderName: 'Força Fitness LTDA',
    holderDocument: '12345678000199',
    bankCode: '341',
    branch: '1234',
    account: '123456',
    accountDigit: '7',
    type: 'checking',
  },
};

describe('utilitários do cadastro', () => {
  it('slug sem acento nem símbolo', () => {
    expect(slugify('Academia Força & Saúde São Paulo')).toBe('academia-forca-saude-sao-paulo');
    expect(slugify('  --  ')).toBe('');
  });
  it('conta mascarada mostra só o final', () => {
    expect(maskAccount('123456', '7')).toBe('***456-7');
    expect(maskAccount('12', 'X')).toBe('12-X');
  });
});

describe('POST /gyms/register', () => {
  it('sem login: 401', async () => {
    expect((await send(as(null), 'POST', '/gyms/register', valid)).status).toBe(401);
  });
  it.each([
    ['CNPJ com pontuação', { ...valid, cnpj: '12.345.678/0001-99' }],
    ['UF minúscula', { ...valid, state: 'sp' }],
    ['sem modalidade', { ...valid, modalityIds: [] }],
    ['raio pequeno', { ...valid, checkinRadiusM: 10 }],
    ['banco inválido', { ...valid, bankAccount: { ...valid.bankAccount, bankCode: '34' } }],
    [
      'documento do titular inválido',
      { ...valid, bankAccount: { ...valid.bankAccount, holderDocument: '123' } },
    ],
  ])('400 com %s', async (_caso, body) => {
    expect((await send(as('athlete'), 'POST', '/gyms/register', body)).status).toBe(400);
  });
});

describe('admin: academias', () => {
  it('só admin', async () => {
    expect((await send(as('gym_staff'), 'GET', '/admin/gyms')).status).toBe(403);
    expect(
      (
        await send(as('athlete'), 'POST', `/admin/gyms/${ID}/review`, {
          decision: 'suspend',
          reason: 'xxx',
        })
      ).status,
    ).toBe(403);
  });
  it.each([
    ['decisão desconhecida', { decision: 'delete' }],
    ['aprovar sem categoria', { decision: 'approve' }],
    ['recusar sem motivo', { decision: 'reject' }],
    ['motivo curto', { decision: 'suspend', reason: 'x' }],
  ])('400 com %s', async (_caso, body) => {
    expect((await send(as('admin'), 'POST', `/admin/gyms/${ID}/review`, body)).status).toBe(400);
  });
  it('filtro de status inválido: 400', async () => {
    expect((await send(as('admin'), 'GET', '/admin/gyms?status=open')).status).toBe(400);
  });
});
