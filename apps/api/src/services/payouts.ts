import type {
  AdminPayoutDetail,
  GymPayoutsResponse,
  Payout,
  PayoutsQuery,
  PayoutsResponse,
} from '@assinatura-academia/contracts';
import type { Db, SQL } from '@assinatura-academia/db';
import { and, desc, eq, isNull, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { localClock } from './capacity';
import { encodeOffsetCursor } from './pagination';
import { PLATFORM_TIMEZONE } from './payoutRules';

const { payouts, payoutEntries, gyms, gymPayoutAccounts } = schema;

// Liquidação dos repasses às academias (ADR 0005). Sem dependência de HTTP.
//
// Fluxo:
// 1. O admin fecha um período até uma data: os lançamentos em aberto de cada academia com
//    check-in até essa data viram um repasse "open" (um comando por academia, todos numa
//    transação). Lançamento atrasado de data já fechada entra no próximo período.
// 2. O admin transfere (Pix/TED, ou Appmax quando houver API) e marca "paid" com o comprovante;
//    os lançamentos passam a "settled". Se a transferência falhar, marca "failed" e pode marcar
//    "paid" depois.

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

const payoutColumns = {
  id: payouts.id,
  gymId: gyms.id,
  gymName: gyms.name,
  periodStart: payouts.periodStart,
  periodEnd: payouts.periodEnd,
  totalCents: payouts.totalCents,
  status: payouts.status,
  reference: payouts.reference,
  failureReason: payouts.failureReason,
  paidAt: payouts.paidAt,
  createdAt: payouts.createdAt,
  checkinCount: sql<number>`(SELECT count(*)::int FROM payout_entries e WHERE e.payout_id = ${payouts.id})`,
};

type PayoutRow = {
  id: string;
  gymId: string;
  gymName: string;
  periodStart: string;
  periodEnd: string;
  totalCents: number;
  status: Payout['status'];
  reference: string | null;
  failureReason: string | null;
  paidAt: Date | null;
  createdAt: Date;
  checkinCount: number;
};

const toPayout = (r: PayoutRow): Payout => ({
  id: r.id,
  gym: { id: r.gymId, name: r.gymName },
  periodStart: r.periodStart,
  periodEnd: r.periodEnd,
  totalCents: r.totalCents,
  checkinCount: Number(r.checkinCount),
  status: r.status,
  reference: r.reference,
  failureReason: r.failureReason,
  paidAt: r.paidAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
});

async function listWhere(
  db: Db,
  where: SQL | undefined,
  limit: number,
  offset: number,
): Promise<PayoutsResponse> {
  const rows = await db
    .select(payoutColumns)
    .from(payouts)
    .innerJoin(gyms, eq(gyms.id, payouts.gymId))
    .where(where)
    .orderBy(desc(payouts.periodEnd), desc(payouts.id))
    .limit(limit + 1)
    .offset(offset);
  return {
    items: rows.slice(0, limit).map(toPayout),
    nextCursor: rows.length > limit ? encodeOffsetCursor(offset + limit) : null,
  };
}

export const listPayouts = (
  db: Db,
  query: Omit<PayoutsQuery, 'cursor'>,
  offset: number,
): Promise<PayoutsResponse> =>
  listWhere(
    db,
    and(
      query.status ? eq(payouts.status, query.status) : undefined,
      query.gymId ? eq(payouts.gymId, query.gymId) : undefined,
    ),
    query.limit,
    offset,
  );

async function getPayout(db: Db, payoutId: string): Promise<Payout | null> {
  const [row] = await db
    .select(payoutColumns)
    .from(payouts)
    .innerJoin(gyms, eq(gyms.id, payouts.gymId))
    .where(eq(payouts.id, payoutId));
  return row ? toPayout(row) : null;
}

export async function getPayoutForAdmin(
  db: Db,
  payoutId: string,
): Promise<AdminPayoutDetail | null> {
  const payout = await getPayout(db, payoutId);
  if (!payout) return null;
  const [account] = await db
    .select({
      holderName: gymPayoutAccounts.holderName,
      holderDocument: gymPayoutAccounts.holderDocument,
      bankCode: gymPayoutAccounts.bankCode,
      branch: gymPayoutAccounts.branch,
      account: gymPayoutAccounts.account,
      accountDigit: gymPayoutAccounts.accountDigit,
      type: gymPayoutAccounts.type,
    })
    .from(gymPayoutAccounts)
    .where(eq(gymPayoutAccounts.gymId, payout.gym.id));
  return { ...payout, account: account ?? null };
}

// Extrato da academia: o que já foi lançado e ainda não fechou + os repasses.
export async function gymPayouts(
  db: Db,
  gymId: string,
  limit: number,
  offset: number,
): Promise<GymPayoutsResponse> {
  const [page, [pending]] = await Promise.all([
    listWhere(db, eq(payouts.gymId, gymId), limit, offset),
    db
      .select({
        totalCents: sql<number>`coalesce(sum(${payoutEntries.amountCents}), 0)::int`,
        checkinCount: sql<number>`count(*)::int`,
      })
      .from(payoutEntries)
      .where(
        and(
          eq(payoutEntries.gymId, gymId),
          eq(payoutEntries.status, 'accrued'),
          isNull(payoutEntries.payoutId),
        ),
      ),
  ]);
  return {
    ...page,
    pending: {
      totalCents: Number(pending?.totalCents ?? 0),
      checkinCount: Number(pending?.checkinCount ?? 0),
    },
  };
}

export type CloseResult = { ok: true; items: Payout[] } | { ok: false; reason: 'period_not_over' };

// Fecha o período até periodEnd (inclusive) para todas as academias com lançamentos em aberto.
// Idempotente: rodar de novo com a mesma data não cria nada (as linhas já têm repasse).
export async function closePayouts(
  db: Db,
  periodEnd: string,
  actorId: string,
  now: Date,
): Promise<CloseResult> {
  if (periodEnd >= localClock(now, PLATFORM_TIMEZONE).dateKey) {
    return { ok: false, reason: 'period_not_over' };
  }
  const gymIds = await db
    .selectDistinct({ gymId: payoutEntries.gymId })
    .from(payoutEntries)
    .innerJoin(schema.checkins, eq(schema.checkins.id, payoutEntries.checkinId))
    .where(
      and(
        eq(payoutEntries.status, 'accrued'),
        isNull(payoutEntries.payoutId),
        sql`${schema.checkins.localDate} <= ${periodEnd}::date`,
      ),
    );
  if (gymIds.length === 0) return { ok: true, items: [] };

  // Um comando por academia. FOR UPDATE: um fechamento concorrente espera e, ao reler, não acha
  // mais os lançamentos (payout_id preenchido), então não duplica.
  const statements = gymIds.map(({ gymId }) => {
    const payoutId = uuidv7();
    return db.execute(sql`
      WITH due AS (
        SELECT e.id, e.amount_cents, c.local_date
        FROM payout_entries e JOIN checkins c ON c.id = e.checkin_id
        WHERE e.gym_id = ${gymId}::uuid AND e.status = 'accrued' AND e.payout_id IS NULL
          AND c.local_date <= ${periodEnd}::date
        FOR UPDATE OF e
      ),
      prev AS (SELECT max(period_end) AS period_end FROM payouts WHERE gym_id = ${gymId}::uuid),
      created AS (
        INSERT INTO payouts (id, gym_id, period_start, period_end, total_cents, status)
        SELECT ${payoutId}::uuid, ${gymId}::uuid,
          coalesce((SELECT period_end + 1 FROM prev), min(due.local_date)),
          ${periodEnd}::date, sum(due.amount_cents), 'open'
        FROM due
        HAVING count(*) > 0
          AND coalesce((SELECT period_end FROM prev), '-infinity'::date) < ${periodEnd}::date
        ON CONFLICT DO NOTHING
        RETURNING id
      ),
      linked AS (
        UPDATE payout_entries e SET payout_id = created.id, updated_at = ${ts(now)}
        FROM created, due WHERE e.id = due.id
        RETURNING e.id
      ),
      audit AS (
        INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, metadata)
        SELECT ${uuidv7()}::uuid, ${actorId}::uuid, 'payout.closed', 'payout', created.id,
          jsonb_build_object('periodEnd', ${periodEnd}::text)
        FROM created
        RETURNING 1
      )
      SELECT id FROM created`);
  });
  const [first, ...rest] = statements;
  if (!first) return { ok: true, items: [] };
  const results = await db.batch([first, ...rest]);
  const ids = results.flatMap((r) => r.rows.map((row) => String(row.id)));
  const items = await Promise.all(ids.map((id) => getPayout(db, id)));
  return { ok: true, items: items.filter((p): p is Payout => p !== null) };
}

export type PayoutDecisionResult =
  { ok: true; payout: Payout } | { ok: false; reason: 'not_found' | 'invalid_status' };

// Marca como pago (open, processing ou failed) e liquida os lançamentos, num comando só.
export async function markPayoutPaid(
  db: Db,
  payoutId: string,
  reference: string,
  actorId: string,
  now: Date,
): Promise<PayoutDecisionResult> {
  const res = await db.execute(sql`
    WITH paid AS (
      UPDATE payouts SET status = 'paid', paid_at = ${ts(now)}, reference = ${reference},
        failure_reason = NULL, updated_at = ${ts(now)}
      WHERE id = ${payoutId}::uuid AND status IN ('open', 'processing', 'failed')
      RETURNING id
    ),
    settled AS (
      UPDATE payout_entries e SET status = 'settled', updated_at = ${ts(now)}
      FROM paid WHERE e.payout_id = paid.id AND e.status = 'accrued'
      RETURNING 1
    ),
    audit AS (
      INSERT INTO audit_logs (id, actor_id, action, entity, entity_id)
      SELECT ${uuidv7()}::uuid, ${actorId}::uuid, 'payout.paid', 'payout', paid.id FROM paid
      RETURNING 1
    )
    SELECT id FROM paid`);
  return decision(db, payoutId, res.rows.length > 0);
}

// Transferência falhou (conta errada, recusada): fica registrada e pode ser paga depois.
export async function markPayoutFailed(
  db: Db,
  payoutId: string,
  reason: string,
  actorId: string,
  now: Date,
): Promise<PayoutDecisionResult> {
  const res = await db.execute(sql`
    WITH failed AS (
      UPDATE payouts SET status = 'failed', failure_reason = ${reason}, updated_at = ${ts(now)}
      WHERE id = ${payoutId}::uuid AND status IN ('open', 'processing')
      RETURNING id
    ),
    audit AS (
      INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, metadata)
      SELECT ${uuidv7()}::uuid, ${actorId}::uuid, 'payout.failed', 'payout', failed.id,
        jsonb_build_object('reason', ${reason}::text)
      FROM failed
      RETURNING 1
    )
    SELECT id FROM failed`);
  return decision(db, payoutId, res.rows.length > 0);
}

async function decision(db: Db, payoutId: string, changed: boolean): Promise<PayoutDecisionResult> {
  const payout = await getPayout(db, payoutId);
  if (!payout) return { ok: false, reason: 'not_found' };
  return changed ? { ok: true, payout } : { ok: false, reason: 'invalid_status' };
}
