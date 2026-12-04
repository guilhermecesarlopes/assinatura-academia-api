import {
  CreateCheckinPackRequestSchema,
  CreateSubscriptionRequestSchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireAuth, requireRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import type { AppmaxClient } from '../services/appmax';
import {
  cancelSubscription,
  getPayment,
  listPayments,
  listActiveCredits,
  purchaseCheckinPack,
  reconcilePayment,
  subscribe,
} from '../services/billing';

// Compras do atleta pela Appmax (ADR 0005). Recusa do meio de pagamento = 422
// `payment_rejected` com a mensagem da Appmax; meio de pagamento fora do ar = 503.

const appmaxOf = (c: Context<Env>): AppmaxClient => {
  const client = c.get('deps').appmax(c.env);
  if (!client) {
    throw new ApiFailure(503, 'payments_unavailable', 'Pagamentos indisponíveis no momento');
  }
  return client;
};

const rejected = (message?: string) =>
  new ApiFailure(422, 'payment_rejected', message ?? 'Pagamento não aprovado');

export const payments = new Hono<Env>()
  // Antes de /:paymentId. O cartão só aparece com o external_id e as chaves configurados.
  .get('/config', requireAuth, (c) => {
    const externalId = c.env.APPMAX_EXTERNAL_ID?.trim();
    const ready = Boolean(externalId && c.get('deps').appmax(c.env));
    return c.json(
      ready && externalId
        ? { card: { enabled: true, scriptUrl: c.env.APPMAX_SCRIPT_URL, externalId } }
        : { card: { enabled: false } },
    );
  })
  .post(
    '/checkin-packs',
    requireRole('athlete'),
    validate('json', CreateCheckinPackRequestSchema),
    async (c) => {
      const result = await purchaseCheckinPack(
        createDb(c.env.DATABASE_URL),
        appmaxOf(c),
        sessionUser(c).id,
        c.req.valid('json'),
        new Date(),
      );
      if (result.ok) return c.json(result.payment, 201);
      if (result.reason === 'category_not_found') {
        throw new HTTPException(400, { message: 'categoryId: categoria não encontrada' });
      }
      throw rejected(result.message);
    },
  )
  // Cobranças do atleta. Antes de /:paymentId.
  .get('/', requireAuth, async (c) =>
    c.json({ items: await listPayments(createDb(c.env.DATABASE_URL), sessionUser(c).id) }),
  )
  // Status do pagamento (o app consulta enquanto o Pix não é pago). Pendente com pedido na
  // Appmax: consulta lá antes de responder.
  .get(
    '/:paymentId',
    requireAuth,
    validate('param', z.object({ paymentId: IdSchema })),
    async (c) => {
      const db = createDb(c.env.DATABASE_URL);
      const { paymentId } = c.req.valid('param');
      const payment = await getPayment(db, paymentId, sessionUser(c).id);
      if (!payment) throw new HTTPException(404, { message: 'Pagamento não encontrado' });
      const appmax = c.get('deps').appmax(c.env);
      if (payment.status !== 'pending' || !appmax) return c.json(payment);
      const fresh = await reconcilePayment(db, appmax, paymentId, new Date());
      return c.json(fresh ?? payment);
    },
  );

export const subscriptionsRoutes = new Hono<Env>()
  .post(
    '/',
    requireRole('athlete'),
    validate('json', CreateSubscriptionRequestSchema),
    async (c) => {
      const result = await subscribe(
        createDb(c.env.DATABASE_URL),
        appmaxOf(c),
        sessionUser(c).id,
        c.req.valid('json'),
        new Date(),
      );
      if (result.ok)
        return c.json({ subscription: result.subscription, payment: result.payment }, 201);
      if (result.reason === 'plan_not_found') {
        throw new HTTPException(400, { message: 'planId: plano não encontrado' });
      }
      if (result.reason === 'already_subscribed') {
        throw new ApiFailure(409, 'conflict', 'Você já tem uma assinatura ativa ou em andamento');
      }
      throw rejected(result.message);
    },
  )
  .post('/current/cancel', requireRole('athlete'), async (c) => {
    const subscription = await cancelSubscription(
      createDb(c.env.DATABASE_URL),
      c.get('deps').appmax(c.env),
      sessionUser(c).id,
      new Date(),
    );
    if (!subscription) throw new HTTPException(404, { message: 'Nenhuma assinatura ativa' });
    return c.json(subscription);
  });

export const credits = new Hono<Env>().get('/', requireAuth, async (c) =>
  c.json(await listActiveCredits(createDb(c.env.DATABASE_URL), sessionUser(c).id, new Date())),
);
