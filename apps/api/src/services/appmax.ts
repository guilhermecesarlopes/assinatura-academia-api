import { z } from 'zod';

// Cliente HTTP da Appmax (ADR 0005). Sem dependência de HTTP do Hono: só fetch.
// Docs: https://docs.appmax.com.br — valores em centavos nas requisições; respostas em {"data": ...}.
// Nunca logar o corpo das respostas: trazem dados pessoais do cliente (LGPD).

export type AppmaxConfig = {
  authUrl: string;
  apiUrl: string;
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => number;
};

export class AppmaxError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fields: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = 'AppmaxError';
  }
}

const TokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});

const ErrorBodySchema = z.object({
  message: z.string().optional(),
  error: z.object({ message: z.string() }).optional(),
  errors: z.record(z.string(), z.array(z.string())).optional(),
});

// Token OAuth2 reaproveitado entre requisições do mesmo isolate do Worker, renovado 1 min antes
// de vencer (a Appmax não tem refresh token: pede-se outro).
const tokens = new Map<string, { value: string; expiresAt: number }>();
const TOKEN_MARGIN_MS = 60_000;

export const resetAppmaxTokenCache = (): void => tokens.clear();

const CustomerResponseSchema = z.object({
  data: z.object({ customer: z.object({ id: z.number().int() }) }),
});

const CreatedOrderResponseSchema = z.object({
  data: z.object({ order: z.object({ id: z.number().int(), status: z.string().optional() }) }),
});

const PixResponseSchema = z.object({
  data: z.object({
    payment: z.object({
      pix_qrcode: z.string().min(1),
      pix_emv: z.string().min(1),
      pix_expiration_date: z.string().nullable().optional(),
    }),
  }),
});

const SubscriptionResponseSchema = z.object({ data: z.object({ id: z.number().int() }) });

const OrderResponseSchema = z.object({
  data: z.object({
    order: z.object({
      id: z.number().int(),
      status: z.string(),
      total_paid: z.number().int().nullable().optional(),
    }),
    payment: z
      .object({
        method: z.string().nullable().optional(),
        paid_at: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});

// "Y-m-d H:i:s" no horário de Brasília, formato que a Appmax pede para datas.
export const appmaxDateTime = (at: Date): string => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
};

export type AppmaxProduct = { sku: string; name: string; quantity: number; unitValueCents: number };

export function createAppmaxClient(config: AppmaxConfig) {
  const doFetch = config.fetch ?? fetch;
  const now = config.now ?? Date.now;
  const cacheKey = `${config.authUrl}|${config.clientId}`;

  async function token(): Promise<string> {
    const cached = tokens.get(cacheKey);
    if (cached && cached.expiresAt - TOKEN_MARGIN_MS > now()) return cached.value;
    const res = await doFetch(`${config.authUrl}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: config.clientId,
        client_secret: config.clientSecret,
      }),
    });
    if (!res.ok) throw new AppmaxError(res.status, 'Falha ao autenticar na Appmax');
    const body = TokenSchema.parse(await res.json());
    tokens.set(cacheKey, { value: body.access_token, expiresAt: now() + body.expires_in * 1000 });
    return body.access_token;
  }

  async function request<T extends z.ZodType>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.infer<T>> {
    const send = async () =>
      doFetch(`${config.apiUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await token()}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? null : JSON.stringify(body),
      });
    let res = await send();
    if (res.status === 401) {
      // Token revogado ou vencido antes da hora: pede outro uma vez.
      tokens.delete(cacheKey);
      res = await send();
    }
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const err = ErrorBodySchema.safeParse(json);
      const message =
        (err.success && (err.data.error?.message ?? err.data.message)) ||
        `Appmax respondeu ${res.status}`;
      throw new AppmaxError(res.status, message, err.success ? (err.data.errors ?? {}) : {});
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new AppmaxError(502, `Resposta inesperada da Appmax em ${method} ${path}`);
    }
    return parsed.data;
  }

  return {
    // Testa as credenciais (usado no diagnóstico do admin).
    async ping(): Promise<void> {
      await token();
    },

    // Cria ou atualiza o cliente. O IP vem do script da Appmax no front (exigido por ela).
    async upsertCustomer(input: {
      firstName: string;
      lastName: string;
      email: string;
      phone: string;
      documentNumber: string;
      ip: string;
    }): Promise<number> {
      const res = await request('POST', '/v1/customers', CustomerResponseSchema, {
        first_name: input.firstName,
        last_name: input.lastName,
        email: input.email,
        phone: input.phone,
        document_number: input.documentNumber,
        ip: input.ip,
      });
      return res.data.customer.id;
    },

    async createOrder(input: {
      customerId: number;
      products: readonly AppmaxProduct[];
      discountCents?: number;
    }): Promise<{ id: number; status: string }> {
      const productsValue = input.products.reduce(
        (sum, p) => sum + p.unitValueCents * p.quantity,
        0,
      );
      const res = await request('POST', '/v1/orders', CreatedOrderResponseSchema, {
        customer_id: input.customerId,
        products_value: productsValue,
        discount_value: input.discountCents ?? 0,
        shipping_value: 0,
        products: input.products.map((p) => ({
          sku: p.sku,
          name: p.name,
          quantity: p.quantity,
          unit_value: p.unitValueCents,
          type: 'digital',
        })),
      });
      return { id: res.data.order.id, status: res.data.order.status ?? 'pendente' };
    },

    async payWithPix(input: {
      orderId: number;
      documentNumber: string;
      expiresAt?: Date;
    }): Promise<{ qrCodePngBase64: string; copyPaste: string; expiresAt: string | null }> {
      const res = await request('POST', '/v1/payments/pix', PixResponseSchema, {
        order_id: input.orderId,
        payment_data: {
          pix: {
            document_number: input.documentNumber,
            ...(input.expiresAt ? { expiration_date: appmaxDateTime(input.expiresAt) } : {}),
          },
        },
      });
      const p = res.data.payment;
      return {
        qrCodePngBase64: p.pix_qrcode,
        copyPaste: p.pix_emv,
        expiresAt: p.pix_expiration_date ?? null,
      };
    },

    // O token do cartão vem do script da Appmax no front: o número do cartão nunca passa aqui.
    // O resultado (aprovado, recusado) se lê depois no pedido ou chega por webhook.
    async payWithCard(input: {
      orderId: number;
      customerId: number;
      cardToken: string;
      holderName: string;
      holderDocumentNumber: string;
      softDescriptor?: string;
    }): Promise<void> {
      await request('POST', '/v1/payments/credit-card', z.unknown(), {
        order_id: input.orderId,
        customer_id: input.customerId,
        payment_data: {
          credit_card: {
            token: input.cardToken,
            holder_name: input.holderName,
            holder_document_number: input.holderDocumentNumber,
            installments: 1,
            ...(input.softDescriptor ? { soft_descriptor: input.softDescriptor } : {}),
          },
        },
      });
    },

    // Assinatura recorrente a partir de um pedido já aprovado (beta na Appmax).
    async createSubscription(input: {
      orderId: number;
      interval: 'month' | 'year';
      intervalCount: number;
    }): Promise<number> {
      const res = await request('POST', '/v1/subscriptions', SubscriptionResponseSchema, {
        order_id: input.orderId,
        interval: input.interval,
        interval_count: input.intervalCount,
      });
      return res.data.id;
    },

    async cancelSubscription(subscriptionId: number, reason?: string): Promise<void> {
      await request(
        'PATCH',
        `/v1/subscriptions/${subscriptionId}/cancel`,
        z.unknown(),
        reason ? { reason } : {},
      );
    },

    async getOrder(orderId: number): Promise<{
      id: number;
      status: string;
      totalPaidCents: number | null;
      method: string | null;
      paidAt: string | null;
    }> {
      const res = await request('GET', `/v1/orders/${orderId}`, OrderResponseSchema);
      return {
        id: res.data.order.id,
        status: res.data.order.status,
        totalPaidCents: res.data.order.total_paid ?? null,
        method: res.data.payment?.method ?? null,
        paidAt: res.data.payment?.paid_at ?? null,
      };
    },
  };
}

export type AppmaxClient = ReturnType<typeof createAppmaxClient>;

// Status de pedido em que o dinheiro entrou (https://docs.appmax.com.br/guides/status-pedidos).
const PAID_STATUSES = new Set(['aprovado', 'integrado', 'pendente_integracao']);
export const isAppmaxOrderPaid = (status: string): boolean => PAID_STATUSES.has(status);

type AppmaxEnv = {
  APPMAX_AUTH_URL: string;
  APPMAX_API_URL: string;
  APPMAX_CLIENT_ID?: string;
  APPMAX_CLIENT_SECRET?: string;
};

export const appmaxEnvironment = (env: AppmaxEnv): 'sandbox' | 'production' =>
  env.APPMAX_API_URL.includes('sandbox') ? 'sandbox' : 'production';

// Cliente a partir das variáveis do Worker; null se as chaves não foram configuradas.
export const appmaxFromEnv = (env: AppmaxEnv): AppmaxClient | null =>
  env.APPMAX_CLIENT_ID && env.APPMAX_CLIENT_SECRET
    ? createAppmaxClient({
        authUrl: env.APPMAX_AUTH_URL,
        apiUrl: env.APPMAX_API_URL,
        clientId: env.APPMAX_CLIENT_ID,
        clientSecret: env.APPMAX_CLIENT_SECRET,
      })
    : null;
