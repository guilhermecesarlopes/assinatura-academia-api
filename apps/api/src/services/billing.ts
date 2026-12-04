import type {
  BillingCustomer,
  CheckinCreditsResponse,
  CreateCheckinPackRequest,
  CreateSubscriptionRequest,
  Payment,
  Subscription,
} from '@assinatura-academia/contracts';
import { CHECKIN_PACK_VALIDITY_DAYS } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, desc, eq, gt, inArray, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import type { AppmaxClient } from './appmax';
import { AppmaxError, isAppmaxOrderPaid } from './appmax';
import { pgErrorCode } from './checkins';

const { users, payments, plans, categories, subscriptions, checkinCredits, auditLogs } = schema;

// Cobrança pela Appmax (ADR 0005). Sem dependência de HTTP.
//
// Regras:
// - A verdade do pagamento é o status do pedido consultado na Appmax (GET /v1/orders/:id);
//   webhook e tela de "já paguei" só disparam a reconciliação.
// - Cada efeito do pagamento confirmado (créditos, período da assinatura) acontece num único
//   comando SQL e só uma vez: o UPDATE do pagamento só passa de "não pago" para "pago".
// - Dados pessoais (CPF, telefone) vão para o cadastro do usuário e para a Appmax; nunca para
//   logs nem auditoria.

export const PIX_EXPIRATION_MINUTES = 30;
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

// ─── Leitura ──────────────────────────────────────────────────────────────────

export async function getPayment(
  db: Db,
  paymentId: string,
  userId?: string,
): Promise<Payment | null> {
  const [p] = await db
    .select()
    .from(payments)
    .where(
      userId
        ? and(eq(payments.id, paymentId), eq(payments.userId, userId))
        : eq(payments.id, paymentId),
    );
  if (!p) return null;
  return toPayment(p, null);
}

// Últimas cobranças do atleta (assinatura e pacotes), mais recentes primeiro.
export async function listPayments(db: Db, userId: string, limit = 24): Promise<Payment[]> {
  const rows = await db
    .select()
    .from(payments)
    .where(eq(payments.userId, userId))
    .orderBy(desc(payments.createdAt))
    .limit(limit);
  return rows.map((p) => toPayment(p, null));
}

type PaymentRow = typeof payments.$inferSelect;

const toPayment = (p: PaymentRow, qrCodePngBase64: string | null): Payment => ({
  id: p.id,
  kind: p.kind,
  method: p.method === 'boleto' ? 'pix' : p.method,
  status: p.status,
  amountCents: p.amountCents,
  createdAt: p.createdAt.toISOString(),
  paidAt: p.paidAt?.toISOString() ?? null,
  failureReason: p.failureReason,
  pix:
    p.status === 'pending' && p.pixCopyPaste
      ? {
          qrCodePngBase64,
          copyPaste: p.pixCopyPaste,
          expiresAt: p.pixExpiresAt?.toISOString() ?? null,
        }
      : null,
});

export async function listActiveCredits(
  db: Db,
  userId: string,
  now: Date,
): Promise<CheckinCreditsResponse> {
  const rows = await db
    .select({
      id: checkinCredits.id,
      quantityTotal: checkinCredits.quantityTotal,
      quantityUsed: checkinCredits.quantityUsed,
      expiresAt: checkinCredits.expiresAt,
      categoryId: categories.id,
      categoryName: categories.name,
      categoryRank: categories.rank,
    })
    .from(checkinCredits)
    .innerJoin(categories, eq(categories.id, checkinCredits.categoryId))
    .where(
      and(
        eq(checkinCredits.userId, userId),
        gt(checkinCredits.expiresAt, now),
        sql`${checkinCredits.quantityUsed} < ${checkinCredits.quantityTotal}`,
      ),
    )
    .orderBy(asc(checkinCredits.expiresAt));
  return {
    items: rows.map((r) => ({
      id: r.id,
      category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
      quantityTotal: r.quantityTotal,
      quantityUsed: r.quantityUsed,
      expiresAt: r.expiresAt.toISOString(),
    })),
  };
}

// ─── Cliente na Appmax ────────────────────────────────────────────────────────

export const splitName = (name: string): { firstName: string; lastName: string } => {
  const [first = 'Cliente', ...rest] = name.trim().split(/\s+/);
  return { firstName: first, lastName: rest.join(' ') || first };
};

async function ensureCustomer(
  db: Db,
  appmax: AppmaxClient,
  userId: string,
  customer: BillingCustomer,
): Promise<number> {
  const [user] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new Error('Usuário não encontrado');
  const customerId = await appmax.upsertCustomer({
    ...splitName(user.name),
    email: user.email,
    phone: customer.phone,
    documentNumber: customer.document,
    ip: customer.ip,
  });
  await db
    .update(users)
    .set({
      document: customer.document,
      phone: customer.phone,
      providerCustomerId: String(customerId),
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
  return customerId;
}

// ─── Efeitos do pagamento ─────────────────────────────────────────────────────

const PERIOD = sql`CASE p.interval WHEN 'monthly' THEN interval '1 month'
  WHEN 'quarterly' THEN interval '3 months' ELSE interval '1 year' END`;

// Pagamento confirmado: marca pago e, no mesmo comando, cria os créditos do pacote ou abre o
// próximo período da assinatura. Idempotente: só age se o pagamento ainda não estava pago
// (um Pix pago no último segundo depois de cancelado aqui ainda vale).
export async function settlePaid(db: Db, paymentId: string, now: Date): Promise<boolean> {
  const res = await db.execute(sql`
    WITH paid AS (
      UPDATE payments SET status = 'paid', paid_at = ${ts(now)}, failure_reason = NULL,
        pix_copy_paste = NULL, updated_at = ${ts(now)}
      WHERE id = ${paymentId}::uuid AND status IN ('pending', 'failed', 'canceled')
      RETURNING id, user_id, kind, subscription_id, pack_category_id, pack_quantity, amount_cents
    ),
    email AS (
      INSERT INTO email_outbox (id, kind, user_id, data)
      SELECT gen_random_uuid(), 'payment_confirmed', user_id,
             jsonb_build_object('paymentId', id, 'paymentKind', kind, 'amountCents', amount_cents)
      FROM paid
    ),
    credit AS (
      INSERT INTO checkin_credits (id, user_id, payment_id, category_id, quantity_total, expires_at)
      SELECT ${uuidv7()}::uuid, user_id, id, pack_category_id, pack_quantity,
             ${ts(now)} + make_interval(days => ${CHECKIN_PACK_VALIDITY_DAYS})
      FROM paid WHERE kind = 'checkin_pack'
      RETURNING 1
    ),
    period AS (
      SELECT s.id,
        CASE WHEN s.status = 'pending' OR s.current_period_end IS NULL
               OR s.current_period_end < ${ts(now)} - interval '35 days'
             THEN ${ts(now)} ELSE s.current_period_end END AS start,
        p.interval
      FROM paid JOIN subscriptions s ON s.id = paid.subscription_id
      JOIN plans p ON p.id = s.plan_id
      WHERE paid.kind = 'subscription_charge'
    ),
    sub AS (
      UPDATE subscriptions s SET status = 'active', current_period_start = period.start,
        current_period_end = period.start + (SELECT ${PERIOD} FROM plans p WHERE p.id = s.plan_id),
        updated_at = ${ts(now)}
      FROM period WHERE s.id = period.id AND s.status IN ('pending', 'active', 'past_due')
      RETURNING 1
    )
    SELECT id FROM paid`);
  return res.rows.length > 0;
}

// Pagamento recusado, expirado ou cancelado. A assinatura que nem começou é encerrada, para o
// atleta poder tentar de novo (o índice único só permite uma assinatura viva).
export async function settleFailed(
  db: Db,
  paymentId: string,
  status: 'failed' | 'canceled',
  reason: string,
  now: Date,
): Promise<boolean> {
  const res = await db.execute(sql`
    WITH failed AS (
      UPDATE payments SET status = ${status}::payment_status, failure_reason = ${reason},
        pix_copy_paste = NULL, updated_at = ${ts(now)}
      WHERE id = ${paymentId}::uuid AND status = 'pending'
      RETURNING id, user_id, kind, amount_cents, subscription_id
    ),
    email AS (
      -- Só recusa avisa; Pix que expirou/foi cancelado não é erro do atleta.
      INSERT INTO email_outbox (id, kind, user_id, data)
      SELECT gen_random_uuid(), 'payment_failed', user_id,
             jsonb_build_object('paymentId', id, 'paymentKind', kind, 'amountCents', amount_cents)
      FROM failed WHERE ${status} = 'failed'
    ),
    sub AS (
      UPDATE subscriptions s SET status = 'canceled', canceled_at = ${ts(now)}, updated_at = ${ts(now)}
      FROM failed WHERE s.id = failed.subscription_id AND s.status = 'pending'
      RETURNING 1
    )
    SELECT 1 FROM failed`);
  return res.rows.length > 0;
}

// Estorno ou chargeback perdido: créditos não usados deixam de valer e a assinatura é encerrada.
export async function settleRefunded(db: Db, paymentId: string, now: Date): Promise<boolean> {
  const res = await db.execute(sql`
    WITH refunded AS (
      UPDATE payments SET status = 'refunded', updated_at = ${ts(now)}
      WHERE id = ${paymentId}::uuid AND status = 'paid'
      RETURNING id, subscription_id
    ),
    credit AS (
      UPDATE checkin_credits c SET expires_at = ${ts(now)}, updated_at = ${ts(now)}
      FROM refunded WHERE c.payment_id = refunded.id
      RETURNING 1
    ),
    sub AS (
      UPDATE subscriptions s SET status = 'canceled', canceled_at = ${ts(now)}, updated_at = ${ts(now)}
      FROM refunded WHERE s.id = refunded.subscription_id AND s.status IN ('active', 'past_due')
      RETURNING 1
    )
    SELECT 1 FROM refunded`);
  return res.rows.length > 0;
}

const FAILED_ORDER_STATUSES = new Set(['cancelado', 'recusado_por_risco']);
const REFUNDED_ORDER_STATUSES = new Set(['estornado', 'chargeback_perdido']);

// Consulta o pedido na Appmax e aplica o efeito correspondente. Devolve o pagamento atualizado.
export async function reconcilePayment(
  db: Db,
  appmax: AppmaxClient,
  paymentId: string,
  now: Date,
): Promise<Payment | null> {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p) return null;
  if (p.providerOrderId === null) return toPayment(p, null);
  const order = await appmax.getOrder(Number(p.providerOrderId));
  if (isAppmaxOrderPaid(order.status)) {
    await settlePaid(db, p.id, now);
  } else if (FAILED_ORDER_STATUSES.has(order.status)) {
    await settleFailed(
      db,
      p.id,
      order.status === 'cancelado' && p.method === 'pix' ? 'canceled' : 'failed',
      order.status === 'recusado_por_risco'
        ? 'Pagamento recusado na análise de risco'
        : 'Pagamento não aprovado',
      now,
    );
  } else if (REFUNDED_ORDER_STATUSES.has(order.status)) {
    await settleRefunded(db, p.id, now);
  }
  return getPayment(db, p.id);
}

// ─── Compra de pacote avulso ──────────────────────────────────────────────────

export type PurchaseResult =
  | { ok: true; payment: Payment }
  | { ok: false; reason: 'category_not_found' | 'provider_rejected'; message?: string };

const providerMessage = (err: unknown): string =>
  err instanceof AppmaxError ? err.message : 'Falha ao falar com o meio de pagamento';

export async function purchaseCheckinPack(
  db: Db,
  appmax: AppmaxClient,
  userId: string,
  input: CreateCheckinPackRequest,
  now: Date,
): Promise<PurchaseResult> {
  const [category] = await db
    .select({ id: categories.id, name: categories.name, price: categories.singleCheckinPriceCents })
    .from(categories)
    .where(eq(categories.id, input.categoryId));
  if (!category) return { ok: false, reason: 'category_not_found' };

  const paymentId = uuidv7();
  await db.insert(payments).values({
    id: paymentId,
    userId,
    kind: 'checkin_pack',
    method: input.method,
    status: 'pending',
    amountCents: category.price * input.quantity,
    packCategoryId: category.id,
    packQuantity: input.quantity,
  });

  try {
    const customerId = await ensureCustomer(db, appmax, userId, input.customer);
    const order = await appmax.createOrder({
      customerId,
      products: [
        {
          sku: `checkin-${category.name.toLowerCase()}`,
          name: `Check-in avulso ${category.name}`,
          quantity: input.quantity,
          unitValueCents: category.price,
        },
      ],
    });
    await db
      .update(payments)
      .set({ providerOrderId: String(order.id), updatedAt: now })
      .where(eq(payments.id, paymentId));

    if (input.method === 'pix') {
      const expiresAt = new Date(now.getTime() + PIX_EXPIRATION_MINUTES * 60_000);
      const pix = await appmax.payWithPix({
        orderId: order.id,
        documentNumber: input.customer.document,
        expiresAt,
      });
      const [row] = await db
        .update(payments)
        .set({ pixCopyPaste: pix.copyPaste, pixExpiresAt: expiresAt, updatedAt: now })
        .where(eq(payments.id, paymentId))
        .returning();
      if (!row) throw new Error('Pagamento sumiu');
      return { ok: true, payment: toPayment(row, pix.qrCodePngBase64) };
    }

    if (!input.card) throw new Error('Cartão ausente');
    await appmax.payWithCard({
      orderId: order.id,
      customerId,
      cardToken: input.card.token,
      holderName: input.card.holderName,
      holderDocumentNumber: input.customer.document,
    });
    const payment = await reconcilePayment(db, appmax, paymentId, now);
    if (!payment) throw new Error('Pagamento sumiu');
    return { ok: true, payment };
  } catch (err) {
    const message = providerMessage(err);
    await settleFailed(db, paymentId, 'failed', message, now);
    if (err instanceof AppmaxError && err.status < 500) {
      return { ok: false, reason: 'provider_rejected', message };
    }
    throw err;
  }
}

// ─── Assinatura ───────────────────────────────────────────────────────────────

export type SubscribeResult =
  | { ok: true; subscription: Subscription; payment: Payment }
  | {
      ok: false;
      reason: 'plan_not_found' | 'already_subscribed' | 'provider_rejected';
      message?: string;
    };

const APPMAX_INTERVAL = {
  monthly: { interval: 'month', intervalCount: 1 },
  quarterly: { interval: 'month', intervalCount: 3 },
  yearly: { interval: 'year', intervalCount: 1 },
} as const;

export async function subscribe(
  db: Db,
  appmax: AppmaxClient,
  userId: string,
  input: CreateSubscriptionRequest,
  now: Date,
): Promise<SubscribeResult> {
  const [plan] = await db
    .select({
      id: plans.id,
      name: plans.name,
      priceCents: plans.priceCents,
      interval: plans.interval,
      categoryId: categories.id,
      categoryName: categories.name,
      categoryRank: categories.rank,
    })
    .from(plans)
    .innerJoin(categories, eq(categories.id, plans.categoryId))
    .where(and(eq(plans.id, input.planId), eq(plans.active, true)));
  if (!plan) return { ok: false, reason: 'plan_not_found' };

  const subscriptionId = uuidv7();
  const paymentId = uuidv7();
  try {
    await db.batch([
      db
        .insert(subscriptions)
        .values({ id: subscriptionId, userId, planId: plan.id, status: 'pending' }),
      db.insert(payments).values({
        id: paymentId,
        userId,
        kind: 'subscription_charge',
        subscriptionId,
        method: 'credit_card',
        status: 'pending',
        amountCents: plan.priceCents,
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'already_subscribed' };
    throw err;
  }

  let orderId: number;
  try {
    const customerId = await ensureCustomer(db, appmax, userId, input.customer);
    const order = await appmax.createOrder({
      customerId,
      products: [
        {
          sku: `plano-${plan.id}`,
          name: `Plano ${plan.name}`,
          quantity: 1,
          unitValueCents: plan.priceCents,
        },
      ],
    });
    orderId = order.id;
    await db
      .update(payments)
      .set({ providerOrderId: String(order.id), updatedAt: now })
      .where(eq(payments.id, paymentId));
    await appmax.payWithCard({
      orderId: order.id,
      customerId,
      cardToken: input.cardToken,
      holderName: input.holderName,
      holderDocumentNumber: input.customer.document,
    });
  } catch (err) {
    const message = providerMessage(err);
    await settleFailed(db, paymentId, 'failed', message, now);
    if (err instanceof AppmaxError && err.status < 500) {
      return { ok: false, reason: 'provider_rejected', message };
    }
    throw err;
  }

  const payment = await reconcilePayment(db, appmax, paymentId, now);
  if (!payment) throw new Error('Pagamento sumiu');

  // Primeira cobrança aprovada: cria a recorrência na Appmax a partir do pedido. Se falhar, a
  // assinatura vale pelo período pago e o problema fica na auditoria para o admin resolver.
  if (payment.status === 'paid') {
    try {
      const providerId = await appmax.createSubscription({
        orderId,
        ...APPMAX_INTERVAL[plan.interval],
      });
      await db
        .update(subscriptions)
        .set({ providerSubscriptionId: String(providerId), updatedAt: now })
        .where(eq(subscriptions.id, subscriptionId));
    } catch (err) {
      await db.insert(auditLogs).values({
        action: 'subscription.recurrence_failed',
        entity: 'subscription',
        entityId: subscriptionId,
        metadata: { error: providerMessage(err) },
      });
    }
  }

  const subscription = await getSubscription(db, subscriptionId);
  if (!subscription) throw new Error('Assinatura sumiu');
  return { ok: true, subscription, payment };
}

export async function getSubscription(
  db: Db,
  subscriptionId: string,
): Promise<Subscription | null> {
  const [row] = await db
    .select({ sub: subscriptions, plan: plans, category: categories })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .innerJoin(categories, eq(categories.id, plans.categoryId))
    .where(eq(subscriptions.id, subscriptionId));
  if (!row) return null;
  return {
    id: row.sub.id,
    status: row.sub.status,
    plan: {
      id: row.plan.id,
      name: row.plan.name,
      category: { id: row.category.id, name: row.category.name, rank: row.category.rank },
      priceCents: row.plan.priceCents,
      interval: row.plan.interval,
    },
    currentPeriodEnd: row.sub.currentPeriodEnd?.toISOString() ?? null,
    canceledAt: row.sub.canceledAt?.toISOString() ?? null,
  };
}

// Cancelamento pelo atleta: a recorrência para na Appmax e o acesso vale até o fim do período
// pago (a rotina do cron encerra depois). Sem período pago, encerra na hora.
export async function cancelSubscription(
  db: Db,
  appmax: AppmaxClient | null,
  userId: string,
  now: Date,
): Promise<Subscription | null> {
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.userId, userId),
        inArray(subscriptions.status, ['pending', 'active', 'past_due']),
      ),
    )
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  if (!sub) return null;
  if (sub.providerSubscriptionId && sub.canceledAt === null) {
    if (!appmax) throw new AppmaxError(503, 'Meio de pagamento indisponível');
    await appmax.cancelSubscription(
      Number(sub.providerSubscriptionId),
      'Cancelado pelo atleta no app',
    );
  }
  const keepsAccess =
    sub.status === 'active' && sub.currentPeriodEnd !== null && sub.currentPeriodEnd > now;
  await db
    .update(subscriptions)
    .set({
      canceledAt: sub.canceledAt ?? now,
      status: keepsAccess ? 'active' : 'canceled',
      updatedAt: now,
    })
    .where(eq(subscriptions.id, sub.id));
  return getSubscription(db, sub.id);
}

// ─── Rotina periódica (cron) ──────────────────────────────────────────────────

const RENEWAL_GRACE = sql`interval '1 day'`;

// - Cancelada pelo atleta e período acabou: encerra.
// - Período acabou sem renovação confirmada (1 dia de tolerância): inadimplente.
// - Assinatura pendente há mais de 24 h (primeira cobrança nunca confirmada): encerra.
// - Pix pendente vencido há mais de 10 min: cancelado (se for pago depois, o webhook ainda vale).
export async function sweepBilling(db: Db, now: Date): Promise<void> {
  await db.batch([
    db.execute(sql`UPDATE subscriptions SET status = 'canceled', updated_at = ${ts(now)}
      WHERE status IN ('active', 'past_due') AND canceled_at IS NOT NULL
        AND current_period_end <= ${ts(now)}`),
    db.execute(sql`WITH due AS (
        UPDATE subscriptions SET status = 'past_due', updated_at = ${ts(now)}
        WHERE status = 'active' AND canceled_at IS NULL
          AND current_period_end < ${ts(now)} - ${RENEWAL_GRACE}
        RETURNING id, user_id
      )
      INSERT INTO email_outbox (id, kind, user_id, data)
      SELECT gen_random_uuid(), 'subscription_past_due', user_id,
             jsonb_build_object('subscriptionId', id)
      FROM due`),
    db.execute(sql`UPDATE subscriptions SET status = 'canceled', canceled_at = ${ts(now)},
        updated_at = ${ts(now)}
      WHERE status = 'pending' AND created_at < ${ts(now)} - interval '24 hours'`),
    db.execute(sql`UPDATE payments SET status = 'canceled', failure_reason = 'Pix expirado',
        pix_copy_paste = NULL, updated_at = ${ts(now)}
      WHERE status = 'pending' AND method = 'pix'
        AND pix_expires_at < ${ts(now)} - interval '10 minutes'`),
  ]);
}
