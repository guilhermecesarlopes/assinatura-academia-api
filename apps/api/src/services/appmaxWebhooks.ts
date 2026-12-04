import type { Db } from '@assinatura-academia/db';
import { and, eq, inArray, isNull, lt, schema, sql } from '@assinatura-academia/db';
import { z } from 'zod';
import type { AppmaxClient } from './appmax';
import { reconcilePayment } from './billing';

const { payments, subscriptions, plans, webhookEvents } = schema;

// Webhooks da Appmax (painel). Sem dependência de HTTP.
// - Autenticidade: header Signature = HMAC-SHA256 (hex) do corpo cru com o segredo do painel.
// - Não há id de evento nem ordem garantida: a chave de idempotência é o hash do corpo, e o
//   efeito vem sempre da consulta do pedido na Appmax (reconcilePayment), nunca do payload.
// - Só gravamos do payload o mínimo para reprocessar (sem nome, e-mail ou CPF do cliente).

const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
}

export const sha256Hex = async (body: string): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', encoder.encode(body)));

// Comparação em tempo constante (não vaza em quantos caracteres a assinatura acertou).
export const safeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export async function verifySignature(
  secret: string,
  body: string,
  signature: string | undefined,
): Promise<boolean> {
  if (!signature) return false;
  return safeEqual(await hmacSha256Hex(secret, body), signature.trim().toLowerCase());
}

const IdLike = z.union([z.number().int(), z.string().regex(/^\d+$/)]).transform(String);

const EnvelopeSchema = z.object({
  event: z.string().min(1),
  data: z
    .object({
      id: IdLike.optional(),
      order_id: IdLike.optional(),
      subscription_id: IdLike.optional(),
      status: z.string().optional(),
    })
    .default({}),
});

export type AppmaxEvent = {
  event: string;
  orderId: string | null;
  subscriptionId: string | null;
  status: string | null;
};

// Só o necessário: tipo do evento e ids. O resto do payload (dados do cliente) é descartado.
export const parseEvent = (body: string): AppmaxEvent | null => {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = EnvelopeSchema.safeParse(json);
  if (!parsed.success) return null;
  const { event, data } = parsed.data;
  const isSubscriptionEvent = data.subscription_id !== undefined;
  return {
    event,
    orderId: data.order_id ?? (isSubscriptionEvent ? null : (data.id ?? null)),
    subscriptionId: data.subscription_id ?? null,
    status: data.status ?? null,
  };
};

// Grava o evento (idempotente pelo hash do corpo). Devolve false se já tinha sido processado.
export async function recordEvent(db: Db, key: string, event: AppmaxEvent): Promise<boolean> {
  await db
    .insert(webhookEvents)
    .values({ provider: 'appmax', eventId: key, type: event.event, payload: event })
    .onConflictDoNothing({ target: webhookEvents.eventId });
  const [row] = await db
    .select({ processedAt: webhookEvents.processedAt })
    .from(webhookEvents)
    .where(eq(webhookEvents.eventId, key));
  return row !== undefined && row.processedAt === null;
}

const SUBSCRIPTION_CANCELED = new Set(['CanceledSubscription', 'SubscriptionCancellationEvent']);

// Aplica o evento. Erros sobem (a rota responde 500 e a Appmax reenvia; o cron também tenta).
export async function applyEvent(
  db: Db,
  appmax: AppmaxClient,
  event: AppmaxEvent,
  now: Date,
): Promise<void> {
  const subscription = event.subscriptionId
    ? (
        await db
          .select({
            id: subscriptions.id,
            userId: subscriptions.userId,
            status: subscriptions.status,
            planId: subscriptions.planId,
          })
          .from(subscriptions)
          .where(eq(subscriptions.providerSubscriptionId, event.subscriptionId))
      )[0]
    : undefined;

  if (event.event === 'ChargeFailed' && subscription) {
    // Inadimplência e aviso por e-mail no mesmo comando (só se a assinatura estava ativa).
    await db.execute(sql`
      WITH due AS (
        UPDATE subscriptions SET status = 'past_due', updated_at = ${now.toISOString()}::timestamptz
        WHERE id = ${subscription.id}::uuid AND status = 'active'
        RETURNING id, user_id
      )
      INSERT INTO email_outbox (id, kind, user_id, data)
      SELECT gen_random_uuid(), 'subscription_past_due', user_id,
             jsonb_build_object('subscriptionId', id)
      FROM due`);
    return;
  }

  if (SUBSCRIPTION_CANCELED.has(event.event) && subscription) {
    await db
      .update(subscriptions)
      .set({ status: 'canceled', canceledAt: now, updatedAt: now })
      .where(
        and(
          eq(subscriptions.id, subscription.id),
          inArray(subscriptions.status, ['pending', 'active', 'past_due']),
        ),
      );
    return;
  }

  if (!event.orderId) return;

  // Renovação da assinatura: cada ciclo é um pedido novo, que ainda não existe aqui.
  if (subscription) {
    const [plan] = await db
      .select({ priceCents: plans.priceCents })
      .from(plans)
      .where(eq(plans.id, subscription.planId));
    if (plan) {
      await db
        .insert(payments)
        .values({
          userId: subscription.userId,
          kind: 'subscription_charge',
          subscriptionId: subscription.id,
          method: 'credit_card',
          status: 'pending',
          amountCents: plan.priceCents,
          providerOrderId: event.orderId,
        })
        .onConflictDoNothing({ target: payments.providerOrderId });
    }
  }

  const [payment] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.providerOrderId, event.orderId));
  if (payment) await reconcilePayment(db, appmax, payment.id, now);
}

export async function markProcessed(db: Db, key: string, now: Date, error: string | null) {
  await db
    .update(webhookEvents)
    .set(
      error === null
        ? { processedAt: now, error: null, updatedAt: now }
        : { error, updatedAt: now },
    )
    .where(eq(webhookEvents.eventId, key));
}

// Cron: reprocessa eventos que falharam (até 3 dias), no máximo a cada 5 minutos cada um.
export async function retryPendingEvents(db: Db, appmax: AppmaxClient, now: Date): Promise<void> {
  const pending = await db
    .select({ eventId: webhookEvents.eventId, payload: webhookEvents.payload })
    .from(webhookEvents)
    .where(
      and(
        eq(webhookEvents.provider, 'appmax'),
        isNull(webhookEvents.processedAt),
        lt(webhookEvents.updatedAt, new Date(now.getTime() - 5 * 60_000)),
        sql`${webhookEvents.createdAt} > ${new Date(now.getTime() - 3 * 86_400_000).toISOString()}::timestamptz`,
      ),
    )
    .limit(20);
  for (const row of pending) {
    const event = StoredEventSchema.safeParse(row.payload);
    if (!event.success) {
      await markProcessed(db, row.eventId, now, null);
      continue;
    }
    try {
      await applyEvent(db, appmax, event.data, now);
      await markProcessed(db, row.eventId, now, null);
    } catch (err) {
      await markProcessed(
        db,
        row.eventId,
        now,
        err instanceof Error ? err.message.slice(0, 200) : 'erro',
      );
    }
  }
}

const StoredEventSchema = z.object({
  event: z.string(),
  orderId: z.string().nullable(),
  subscriptionId: z.string().nullable(),
  status: z.string().nullable(),
});
