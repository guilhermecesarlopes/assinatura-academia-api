import { IntegrationStatusSchema } from '@assinatura-academia/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import {
  AppmaxError,
  appmaxDateTime,
  createAppmaxClient,
  isAppmaxOrderPaid,
  resetAppmaxTokenCache,
} from '../src/services/appmax';

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };

// fetch falso: responde em ordem e guarda as chamadas.
const fakeFetch = (responses: Array<{ status?: number; body: unknown }>) => {
  const calls: Call[] = [];
  const queue = [...responses];
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const next = queue.shift();
    if (!next) throw new Error('chamada inesperada');
    const body = init?.body;
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body:
        typeof body === 'string' ? body : body instanceof URLSearchParams ? body.toString() : null,
    });
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  return { calls, impl: impl as typeof fetch };
};

const token = { body: { access_token: 'tk-1', token_type: 'Bearer', expires_in: 3600 } };
let clock = 0;
const client = (responses: Array<{ status?: number; body: unknown }>) => {
  const f = fakeFetch(responses);
  return {
    calls: f.calls,
    appmax: createAppmaxClient({
      authUrl: 'https://auth.test',
      apiUrl: 'https://api.test',
      clientId: 'id',
      clientSecret: 'segredo',
      fetch: f.impl,
      now: () => clock,
    }),
  };
};

beforeEach(() => {
  resetAppmaxTokenCache();
  clock = 1_000_000;
});

describe('cliente Appmax', () => {
  it('autentica com client_credentials em form-urlencoded e usa Bearer', async () => {
    const { appmax, calls } = client([
      token,
      { status: 201, body: { data: { customer: { id: 42 } } } },
    ]);
    const id = await appmax.upsertCustomer({
      firstName: 'Ana',
      lastName: 'Lima',
      email: 'ana@example.com',
      phone: '11999999999',
      documentNumber: '19100000000',
      ip: '127.0.0.1',
    });
    expect(id).toBe(42);
    expect(calls[0]?.url).toBe('https://auth.test/oauth2/token');
    expect(calls[0]?.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0]?.body).toBe('grant_type=client_credentials&client_id=id&client_secret=segredo');
    expect(calls[1]?.url).toBe('https://api.test/v1/customers');
    expect(calls[1]?.headers['authorization']).toBe('Bearer tk-1');
    expect(JSON.parse(calls[1]?.body ?? '')).toMatchObject({
      first_name: 'Ana',
      document_number: '19100000000',
    });
  });

  it('reaproveita o token até 1 min antes de vencer', async () => {
    const order = { body: { data: { order: { id: 7, status: 'pendente' } } } };
    const { appmax, calls } = client([
      token,
      order,
      order,
      { body: { ...token.body, access_token: 'tk-2' } },
      order,
    ]);
    const input = {
      customerId: 1,
      products: [{ sku: 'p', name: 'Plano', quantity: 1, unitValueCents: 100 }],
    };
    await appmax.createOrder(input);
    await appmax.createOrder(input);
    clock += 3_540_001;
    await appmax.createOrder(input);
    expect(calls.map((c) => c.url.replace('https://', ''))).toEqual([
      'auth.test/oauth2/token',
      'api.test/v1/orders',
      'api.test/v1/orders',
      'auth.test/oauth2/token',
      'api.test/v1/orders',
    ]);
    expect(calls[4]?.headers['authorization']).toBe('Bearer tk-2');
  });

  it('pede token novo uma vez se a API responder 401', async () => {
    const { appmax, calls } = client([
      token,
      { status: 401, body: { message: 'Unauthenticated' } },
      { body: { ...token.body, access_token: 'tk-2' } },
      {
        body: {
          data: {
            order: { id: 9, status: 'aprovado', total_paid: 4990 },
            payment: { method: 'pix', paid_at: '2026-12-04 10:00:00' },
          },
        },
      },
    ]);
    expect(await appmax.getOrder(9)).toEqual({
      id: 9,
      status: 'aprovado',
      totalPaidCents: 4990,
      method: 'pix',
      paidAt: '2026-12-04 10:00:00',
    });
    expect(calls[3]?.headers['authorization']).toBe('Bearer tk-2');
  });

  it('pedido soma os produtos em centavos', async () => {
    const { appmax, calls } = client([
      token,
      { status: 201, body: { data: { order: { id: 1, status: 'pendente' } } } },
    ]);
    await appmax.createOrder({
      customerId: 5,
      products: [{ sku: 'pack-5', name: '5 check-ins', quantity: 2, unitValueCents: 2500 }],
    });
    expect(JSON.parse(calls[1]?.body ?? '')).toEqual({
      customer_id: 5,
      products_value: 5000,
      discount_value: 0,
      shipping_value: 0,
      products: [
        { sku: 'pack-5', name: '5 check-ins', quantity: 2, unit_value: 2500, type: 'digital' },
      ],
    });
  });

  it('Pix devolve QR code, copia e cola e validade', async () => {
    const { appmax, calls } = client([
      token,
      {
        body: {
          data: {
            payment: {
              pix_qrcode: 'iVBOR',
              pix_emv: '000201...',
              pix_expiration_date: '2026-12-04 10:30:00',
            },
          },
        },
      },
    ]);
    const pix = await appmax.payWithPix({
      orderId: 3,
      documentNumber: '19100000000',
      expiresAt: new Date('2026-12-04T13:30:00Z'),
    });
    expect(pix).toEqual({
      qrCodePngBase64: 'iVBOR',
      copyPaste: '000201...',
      expiresAt: '2026-12-04 10:30:00',
    });
    expect(JSON.parse(calls[1]?.body ?? '')).toEqual({
      order_id: 3,
      payment_data: {
        pix: { document_number: '19100000000', expiration_date: '2026-12-04 10:30:00' },
      },
    });
  });

  it('erro da API vira AppmaxError com mensagem e campos', async () => {
    const { appmax } = client([
      token,
      { status: 422, body: { message: 'Dados inválidos', errors: { email: ['inválido'] } } },
    ]);
    const err = await appmax.createOrder({ customerId: 1, products: [] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppmaxError);
    expect(err).toMatchObject({
      status: 422,
      message: 'Dados inválidos',
      fields: { email: ['inválido'] },
    });
  });

  it('resposta fora do formato vira erro 502', async () => {
    const { appmax } = client([token, { body: { data: {} } }]);
    await expect(appmax.getOrder(1)).rejects.toMatchObject({ status: 502 });
  });

  it('credencial errada: erro sem vazar o segredo', async () => {
    const { appmax } = client([{ status: 401, body: { error: 'invalid_client' } }]);
    const err = await appmax.ping().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401 });
    expect(String((err as Error).message)).not.toContain('segredo');
  });
});

describe('utilitários', () => {
  it('data no formato e fuso da Appmax', () => {
    expect(appmaxDateTime(new Date('2026-12-04T02:05:09Z'))).toBe('2026-12-03 23:05:09');
  });
  it('status pagos', () => {
    expect(['aprovado', 'integrado', 'pendente_integracao'].every(isAppmaxOrderPaid)).toBe(true);
    expect(['pendente', 'autorizado', 'cancelado', 'estornado'].some(isAppmaxOrderPaid)).toBe(
      false,
    );
  });
});

describe('GET /admin/integrations/appmax', () => {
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
  const as = (role: 'admin' | 'athlete') =>
    createApp({
      resolveSession: async () => ({ id: 'u', role, status: 'active' }),
      gymRoleOf: async () => null,
    });

  it('só admin', async () => {
    expect((await as('athlete').request('/admin/integrations/appmax', {}, env)).status).toBe(403);
  });

  it('sem chaves: não configurado, sem chamar a Appmax', async () => {
    const res = await as('admin').request('/admin/integrations/appmax', {}, env);
    const body = IntegrationStatusSchema.parse(await res.json());
    expect(body).toMatchObject({ environment: 'sandbox', configured: false, authenticated: false });
  });
});
