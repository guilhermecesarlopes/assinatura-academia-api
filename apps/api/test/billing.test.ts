import { PaymentsConfigSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { AppmaxClient } from '../src/services/appmax';
import {
  hmacSha256Hex,
  parseEvent,
  safeEqual,
  verifySignature,
} from '../src/services/appmaxWebhooks';
import { splitName } from '../src/services/billing';

const env = {
  DATABASE_URL: 'postgresql://test',
  APP_VERSION: 'test',
  ALLOWED_ORIGIN: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  BETTER_AUTH_URL: 'http://localhost:8787',
  APPMAX_AUTH_URL: 'https://auth.sandboxappmax.com.br',
  APPMAX_API_URL: 'https://api.sandboxappmax.com.br',
  APPMAX_SCRIPT_URL: 'https://scripts.sandboxappmax.com.br/appmax.min.js',
  APPMAX_WEBHOOK_SECRET: 'w'.repeat(40),
};
const ID = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';

const app = (role: 'athlete' | 'gym_staff' | null, appmax: AppmaxClient | null = null) =>
  createApp({
    resolveSession: async () => (role ? { id: 'u', role, status: 'active' } : null),
    gymRoleOf: async () => null,
    appmax: () => appmax,
  });
const post = (
  a: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) =>
  a.request(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    env,
  );

const customer = { document: '19100000000', phone: '11999999999', ip: '200.100.50.25' };

describe('assinatura do webhook', () => {
  it('HMAC-SHA256 em hex (vetor conhecido)', async () => {
    expect(await hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog')).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
  });
  it('confere a assinatura e recusa a errada ou ausente', async () => {
    const sig = await hmacSha256Hex('s', '{"a":1}');
    expect(await verifySignature('s', '{"a":1}', sig)).toBe(true);
    expect(await verifySignature('s', '{"a":1}', sig.toUpperCase())).toBe(true);
    expect(await verifySignature('s', '{"a":2}', sig)).toBe(false);
    expect(await verifySignature('s', '{"a":1}', undefined)).toBe(false);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});

describe('leitura do evento', () => {
  it('pedido: id do pedido em data.id; descarta dados do cliente', () => {
    const ev = parseEvent(
      JSON.stringify({
        environment: 'production',
        event: 'OrderPaid',
        data: {
          id: 99042,
          status: 'aprovado',
          customer: { email: 'x@y.com', document_number: '123' },
        },
      }),
    );
    expect(ev).toEqual({
      event: 'OrderPaid',
      orderId: '99042',
      subscriptionId: null,
      status: 'aprovado',
    });
    expect(JSON.stringify(ev)).not.toContain('x@y.com');
  });
  it('assinatura: order_id e subscription_id', () => {
    expect(
      parseEvent(
        JSON.stringify({
          event: 'ChargeSuccess',
          data: { order_id: '12', subscription_id: 10, uuid: 'u' },
        }),
      ),
    ).toEqual({ event: 'ChargeSuccess', orderId: '12', subscriptionId: '10', status: null });
    expect(
      parseEvent(JSON.stringify({ event: 'ChargeFailed', data: { id: 5, subscription_id: 10 } })),
    ).toMatchObject({ orderId: null, subscriptionId: '10' });
  });
  it('corpo inválido', () => {
    expect(parseEvent('nao-json')).toBeNull();
    expect(parseEvent(JSON.stringify({ data: {} }))).toBeNull();
  });
});

describe('nome para a Appmax', () => {
  it('separa primeiro nome e sobrenome', () => {
    expect(splitName('  Ana  Maria Lima ')).toEqual({ firstName: 'Ana', lastName: 'Maria Lima' });
    expect(splitName('Ana')).toEqual({ firstName: 'Ana', lastName: 'Ana' });
  });
});

describe('POST /webhooks/appmax', () => {
  it('sem assinatura ou com assinatura errada: 401 sem tocar no banco', async () => {
    const body = JSON.stringify({ event: 'OrderPaid', data: { id: 1 } });
    expect((await post(app(null), '/webhooks/appmax', body)).status).toBe(401);
    expect(
      (await post(app(null), '/webhooks/appmax', body, { Signature: 'ab'.repeat(32) })).status,
    ).toBe(401);
  });
  it('assinado mas fora do formato: 200 ignorado', async () => {
    const body = '{"foo":1}';
    const sig = await hmacSha256Hex(env.APPMAX_WEBHOOK_SECRET, body);
    const res = await post(app(null), '/webhooks/appmax', body, { Signature: sig });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
  });
});

describe('compras: permissões e validação', () => {
  const pack = { categoryId: ID, quantity: 5, method: 'pix', customer };
  it('sem login 401; equipe de academia 403', async () => {
    expect((await post(app(null), '/payments/checkin-packs', pack)).status).toBe(401);
    expect((await post(app('gym_staff'), '/payments/checkin-packs', pack)).status).toBe(403);
  });
  it.each([
    ['quantidade fora dos pacotes', { ...pack, quantity: 3 }],
    ['cartão sem token', { ...pack, method: 'credit_card' }],
    ['CPF com pontuação', { ...pack, customer: { ...customer, document: '191.000.000-00' } }],
    ['IP inválido', { ...pack, customer: { ...customer, ip: 'localhost' } }],
    ['boleto', { ...pack, method: 'boleto' }],
  ])('pacote: 400 com %s', async (_caso, body) => {
    expect((await post(app('athlete'), '/payments/checkin-packs', body)).status).toBe(400);
  });
  it('Appmax sem credenciais: 503', async () => {
    const res = await post(app('athlete'), '/payments/checkin-packs', pack);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'payments_unavailable' } });
  });
  it('assinatura: 400 sem dados de cobrança; 503 sem Appmax', async () => {
    const sub = {
      planId: ID,
      paymentMethod: 'credit_card',
      cardToken: 'tok_123456',
      holderName: 'Ana Lima',
    };
    expect((await post(app('athlete'), '/subscriptions', sub)).status).toBe(400);
    expect((await post(app('athlete'), '/subscriptions', { ...sub, customer })).status).toBe(503);
  });
});

describe('configuração do checkout', () => {
  const get = (a: ReturnType<typeof createApp>, extra: Record<string, string> = {}) =>
    a.request('/payments/config', {}, { ...env, ...extra });
  const fakeAppmax = {} as AppmaxClient;

  it('exige login', async () => {
    expect((await get(app(null))).status).toBe(401);
  });
  it('sem external_id ou sem chaves, cartão indisponível', async () => {
    const parse = async (res: Response) => PaymentsConfigSchema.parse(await res.json());
    expect(await parse(await get(app('athlete', fakeAppmax)))).toEqual({
      card: { enabled: false },
    });
    expect(await parse(await get(app('athlete', null), { APPMAX_EXTERNAL_ID: 'ext-1' }))).toEqual({
      card: { enabled: false },
    });
  });
  it('com tudo configurado, devolve o script do ambiente e o external_id', async () => {
    const res = await get(app('athlete', fakeAppmax), { APPMAX_EXTERNAL_ID: ' ext-1 ' });
    expect(PaymentsConfigSchema.parse(await res.json())).toEqual({
      card: {
        enabled: true,
        scriptUrl: 'https://scripts.sandboxappmax.com.br/appmax.min.js',
        externalId: 'ext-1',
      },
    });
  });
});

describe('cobranças do atleta', () => {
  it('exige login', async () => {
    expect((await app(null).request('/payments', {}, env)).status).toBe(401);
  });
});
