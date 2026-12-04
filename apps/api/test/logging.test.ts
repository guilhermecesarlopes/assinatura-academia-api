import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { errorFields } from '../src/services/log';

// Logs estruturados: id da requisição, rota sem ids e nenhum dado pessoal vindo de erros.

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

class FakePgError extends Error {
  code = '23502';
  detail = 'Failing row contains (ana@exemplo.com, 19100000000)';
}

afterEach(() => vi.restoreAllMocks());

describe('logs', () => {
  it('erro do Postgres: só tipo, mensagem e código, nunca o detail', () => {
    const fields = errorFields(new Error('falhou', { cause: new FakePgError('null value') }));
    expect(fields.pgCode).toBe('23502');
    expect(JSON.stringify(fields)).not.toContain('ana@exemplo.com');
  });

  it('requisição: x-request-id e linha JSON com a rota em padrão', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => {});
    const app = createApp({ resolveSession: async () => null, gymRoleOf: async () => null });
    const res = await app.request('/health', { headers: { 'cf-ray': 'ray-123' } }, env);
    expect(res.headers.get('x-request-id')).toBe('ray-123');
    const line = JSON.parse(String(info.mock.calls.at(-1)?.[0]));
    expect(line).toMatchObject({ event: 'http.request', requestId: 'ray-123', status: 200 });
  });

  it('erro interno: 500 com requestId e log sem dado pessoal', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const app = createApp({
      resolveSession: async () => {
        throw new FakePgError('null value in column');
      },
      gymRoleOf: async () => null,
    });
    const res = await app.request(
      '/gyms/0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f/payouts?email=ana@exemplo.com',
      { headers: { 'cf-ray': 'ray-500' } },
      env,
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({
      error: { code: 'internal_error', requestId: 'ray-500' },
    });
    const logged = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('"event":"http.error"');
    expect(logged).toContain('/gyms/:gymId/payouts');
    expect(logged).not.toContain('ana@exemplo.com');
    expect(logged).not.toContain('19100000000');
  });
});
