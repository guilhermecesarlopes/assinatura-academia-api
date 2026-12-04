import type {
  CategoryRef,
  Checkin,
  CheckinRefusalCode,
  CreateCheckinRequest,
  ReceptionQueueResponse,
} from '@assinatura-academia/contracts';
import { CHECKIN_WINDOW_MINUTES } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, desc, eq, gt, gte, inArray, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import type { GymCapacityInput } from './capacity';
import {
  capacityAt,
  loadCapacityRules,
  loadReservedSlots,
  localClock,
  slotOccupancy,
  slotStartOf,
} from './capacity';
import { checkGeofence, chooseEntitlement } from './checkinRules';

const { checkins, gyms, categories, subscriptions, plans, checkinCredits, users } = schema;

// Check-in do atleta e confirmação pela recepção. Sem dependência de HTTP.
//
// O driver HTTP do Neon não tem transação interativa, então cada gravação que mexe em mais de
// uma tabela (vaga do horário, crédito avulso, check-in) é UM comando SQL com CTEs: ou tudo
// é gravado, ou nada. As constraints do banco fecham as corridas (limite diário, crédito).

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

// Código do erro do Postgres (o drizzle embrulha o erro do driver em `cause`).
export const pgErrorCode = (err: unknown): string | undefined => {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && typeof cur === 'object' && cur !== null; depth++) {
    if ('code' in cur && typeof cur.code === 'string') return cur.code;
    cur = 'cause' in cur ? cur.cause : undefined;
  }
  return undefined;
};

const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

const categoryOf = (r: { categoryId: string; categoryName: string; categoryRank: number }) => ({
  id: r.categoryId,
  name: r.categoryName,
  rank: r.categoryRank,
});

const categoryColumns = {
  categoryId: categories.id,
  categoryName: categories.name,
  categoryRank: categories.rank,
};

// Efeitos da entrada confirmada, no mesmo comando da confirmação (CTEs extras sobre o CTE
// `source`, que devolve id, user_id, gym_id, local_date e confirmed_at do check-in):
// - lançamento de repasse para a academia, com o valor da categoria da academia vigente no dia
//   do check-in (payout_rules). Sem regra cadastrada, o lançamento sai com 0 e aparece no
//   relatório do admin para correção;
// - treino no histórico do atleta.
const onConfirmed = (source: 'confirmed') => sql`,
    entry AS (
      INSERT INTO payout_entries (id, checkin_id, gym_id, amount_cents)
      SELECT ${uuidv7()}::uuid, c.id, c.gym_id, coalesce((
        SELECT r.amount_per_checkin_cents
        FROM payout_rules r JOIN gyms g ON g.category_id = r.category_id
        WHERE g.id = c.gym_id AND r.effective_from <= c.local_date
        ORDER BY r.effective_from DESC LIMIT 1
      ), 0)
      FROM ${sql.raw(source)} c
      RETURNING 1
    ),
    workout AS (
      INSERT INTO workouts (id, user_id, checkin_id, gym_id, source, started_at)
      SELECT ${uuidv7()}::uuid, c.user_id, c.id, c.gym_id, 'checkin', c.confirmed_at
      FROM ${sql.raw(source)} c
      RETURNING 1
    )`;

// ─── Criação ──────────────────────────────────────────────────────────────────

export type CreateCheckinResult =
  { ok: true; checkin: Checkin } | { ok: false; code: CheckinRefusalCode };

export async function createCheckin(
  db: Db,
  userId: string,
  input: CreateCheckinRequest,
  now: Date,
): Promise<CreateCheckinResult> {
  const [gym] = await db
    .select({
      id: gyms.id,
      name: gyms.name,
      status: gyms.status,
      latitude: gyms.latitude,
      longitude: gyms.longitude,
      checkinRadiusM: gyms.checkinRadiusM,
      timezone: gyms.timezone,
      defaultHourlyCapacity: gyms.defaultHourlyCapacity,
      autoConfirm: gyms.autoConfirm,
      ...categoryColumns,
    })
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(eq(gyms.id, input.gymId));
  if (!gym || gym.status !== 'approved') return { ok: false, code: 'gym_unavailable' };

  const geo = checkGeofence({ gym, ...input });
  if (!geo.ok) return geo;

  const { dateKey } = localClock(now, gym.timezone);
  const choice = chooseEntitlement({
    gymCategory: categoryOf(gym),
    subscription: await loadSubscription(db, userId, dateKey),
    credits: await loadCredits(db, userId, now),
    now,
  });
  if (!choice.ok) return choice;

  const slot = slotStartOf(now);
  const rules = await loadCapacityRules(db, [gym.id]);
  const capacity = capacityAt(
    {
      timezone: gym.timezone,
      defaultHourlyCapacity: gym.defaultHourlyCapacity,
      rules: rules.get(gym.id) ?? [],
    },
    slot,
  );
  if (capacity <= 0) return { ok: false, code: 'slot_full' };

  const id = uuidv7();
  const expiresAt = new Date(now.getTime() + CHECKIN_WINDOW_MINUTES * 60_000);
  const subscriptionId = choice.source === 'subscription' ? choice.subscriptionId : null;
  const creditId = choice.source === 'credit' ? choice.creditId : null;
  const status = gym.autoConfirm ? 'confirmed' : 'pending';

  // 1) reserva a vaga do horário (cria o slot com a capacidade de agora ou soma 1 se couber);
  // 2) consome o crédito avulso, só se a vaga foi reservada;
  // 3) grava o check-in, só se a vaga foi reservada. Crédito esgotado no meio do caminho deixa
  //    credit_id nulo e a CHECK checkins_source_ref desfaz o comando inteiro; check-in do dia
  //    repetido viola o índice único e também desfaz tudo.
  const query = sql`
    WITH slot AS (
      INSERT INTO gym_slot_occupancy AS o (gym_id, slot_start, capacity, used)
      VALUES (${gym.id}::uuid, ${ts(slot)}, ${capacity}, 1)
      ON CONFLICT (gym_id, slot_start) DO UPDATE SET used = o.used + 1 WHERE o.used < o.capacity
      RETURNING o.gym_id
    ),
    credit AS (
      UPDATE checkin_credits
      SET quantity_used = quantity_used + 1, updated_at = ${ts(now)}
      WHERE id = ${creditId}::uuid
        AND quantity_used < quantity_total
        AND expires_at > ${ts(now)}
        AND EXISTS (SELECT 1 FROM slot)
      RETURNING id
    ),
    confirmed AS (
    INSERT INTO checkins (
      id, created_at, updated_at, user_id, gym_id, source, subscription_id, credit_id, status,
      latitude, longitude, gps_accuracy_m, distance_m, local_date, slot_start, expires_at,
      confirmed_at, confirmation_method
    )
    SELECT
      ${id}::uuid, ${ts(now)}, ${ts(now)}, ${userId}::uuid, ${gym.id}::uuid,
      ${choice.source}::checkin_source, ${subscriptionId}::uuid,
      ${creditId === null ? sql`NULL::uuid` : sql`(SELECT id FROM credit)`},
      ${status}::checkin_status,
      ${input.latitude}::double precision, ${input.longitude}::double precision,
      ${input.accuracyM}, ${geo.distanceM}, ${dateKey}::date, ${ts(slot)}, ${ts(expiresAt)},
      ${gym.autoConfirm ? ts(now) : sql`NULL::timestamptz`},
      ${gym.autoConfirm ? sql`'auto'::confirmation_method` : sql`NULL::confirmation_method`}
    WHERE EXISTS (SELECT 1 FROM slot)
    RETURNING id, user_id, gym_id, local_date, confirmed_at
    )${gym.autoConfirm ? onConfirmed('confirmed') : sql``}
    SELECT id FROM confirmed`;

  try {
    const res = await db.execute(query);
    if (res.rows.length === 0) return { ok: false, code: 'slot_full' };
  } catch (err) {
    const code = pgErrorCode(err);
    if (code === UNIQUE_VIOLATION) return { ok: false, code: 'daily_limit_reached' };
    if (code === CHECK_VIOLATION && creditId !== null) return { ok: false, code: 'no_entitlement' };
    throw err;
  }

  return {
    ok: true,
    checkin: {
      id,
      status,
      source: choice.source,
      gym: { id: gym.id, name: gym.name },
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      confirmedAt: gym.autoConfirm ? now.toISOString() : null,
      rejectionReason: null,
    },
  };
}

async function loadSubscription(db: Db, userId: string, dateKey: string) {
  const [sub] = await db
    .select({
      id: subscriptions.id,
      status: subscriptions.status,
      currentPeriodEnd: subscriptions.currentPeriodEnd,
      ...categoryColumns,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .innerJoin(categories, eq(categories.id, plans.categoryId))
    .where(
      and(
        eq(subscriptions.userId, userId),
        inArray(subscriptions.status, ['pending', 'active', 'past_due']),
      ),
    );
  if (!sub) return null;
  const used = await db
    .select({ id: checkins.id })
    .from(checkins)
    .where(
      and(
        eq(checkins.subscriptionId, sub.id),
        eq(checkins.localDate, dateKey),
        inArray(checkins.status, ['pending', 'confirmed']),
      ),
    )
    .limit(1);
  return {
    id: sub.id,
    status: sub.status,
    currentPeriodEnd: sub.currentPeriodEnd,
    category: categoryOf(sub),
    usedToday: used.length > 0,
  };
}

async function loadCredits(db: Db, userId: string, now: Date) {
  const rows = await db
    .select({
      id: checkinCredits.id,
      quantityTotal: checkinCredits.quantityTotal,
      quantityUsed: checkinCredits.quantityUsed,
      expiresAt: checkinCredits.expiresAt,
      ...categoryColumns,
    })
    .from(checkinCredits)
    .innerJoin(categories, eq(categories.id, checkinCredits.categoryId))
    .where(
      and(
        eq(checkinCredits.userId, userId),
        gt(checkinCredits.expiresAt, now),
        sql`${checkinCredits.quantityUsed} < ${checkinCredits.quantityTotal}`,
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    category: categoryOf(r),
    remaining: r.quantityTotal - r.quantityUsed,
    expiresAt: r.expiresAt,
  }));
}

// ─── Leitura pelo atleta ──────────────────────────────────────────────────────

export async function getCheckin(
  db: Db,
  checkinId: string,
  userId: string,
  now: Date,
): Promise<Checkin | null> {
  await expireDueCheckins(db, now, { checkinId });
  const [row] = await db
    .select({
      id: checkins.id,
      status: checkins.status,
      source: checkins.source,
      gymId: gyms.id,
      gymName: gyms.name,
      createdAt: checkins.createdAt,
      expiresAt: checkins.expiresAt,
      confirmedAt: checkins.confirmedAt,
      rejectionReason: checkins.rejectionReason,
    })
    .from(checkins)
    .innerJoin(gyms, eq(gyms.id, checkins.gymId))
    .where(and(eq(checkins.id, checkinId), eq(checkins.userId, userId)));
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    source: row.source,
    gym: { id: row.gymId, name: row.gymName },
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    rejectionReason: row.rejectionReason,
  };
}

// Check-in mais recente do atleta nas últimas 24 h (já com a expiração aplicada).
export async function latestCheckin(db: Db, userId: string, now: Date): Promise<Checkin | null> {
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const [row] = await db
    .select({ id: checkins.id })
    .from(checkins)
    .where(and(eq(checkins.userId, userId), gte(checkins.createdAt, since)))
    .orderBy(desc(checkins.createdAt))
    .limit(1);
  return row ? getCheckin(db, row.id, userId, now) : null;
}

// ─── Fila e decisão da recepção ───────────────────────────────────────────────

const urlOrNull = (value: string | null): string | null =>
  value !== null && z.url().safeParse(value).success ? value : null;

export async function receptionQueue(
  db: Db,
  gymId: string,
  now: Date,
): Promise<ReceptionQueueResponse | null> {
  const [gym] = await db
    .select({
      id: gyms.id,
      timezone: gyms.timezone,
      defaultHourlyCapacity: gyms.defaultHourlyCapacity,
    })
    .from(gyms)
    .where(eq(gyms.id, gymId));
  if (!gym) return null;

  await expireDueCheckins(db, now, { gymId });

  const slot = slotStartOf(now);
  const [rows, rules, reserved] = await Promise.all([
    db
      .select({
        id: checkins.id,
        athleteId: users.id,
        athleteName: users.name,
        athleteImage: users.image,
        distanceM: checkins.distanceM,
        createdAt: checkins.createdAt,
        expiresAt: checkins.expiresAt,
        ...categoryColumns,
      })
      .from(checkins)
      .innerJoin(users, eq(users.id, checkins.userId))
      .leftJoin(subscriptions, eq(subscriptions.id, checkins.subscriptionId))
      .leftJoin(plans, eq(plans.id, subscriptions.planId))
      .leftJoin(checkinCredits, eq(checkinCredits.id, checkins.creditId))
      .innerJoin(
        categories,
        sql`${categories.id} = coalesce(${plans.categoryId}, ${checkinCredits.categoryId})`,
      )
      .where(
        and(eq(checkins.gymId, gymId), eq(checkins.status, 'pending'), gt(checkins.expiresAt, now)),
      )
      .orderBy(asc(checkins.createdAt))
      .limit(100),
    loadCapacityRules(db, [gymId]),
    loadReservedSlots(db, [gymId], [slot]),
  ]);

  const capacity: GymCapacityInput = {
    timezone: gym.timezone,
    defaultHourlyCapacity: gym.defaultHourlyCapacity,
    rules: rules.get(gymId) ?? [],
  };
  return {
    items: rows.map((r) => ({
      id: r.id,
      athlete: { id: r.athleteId, name: r.athleteName, photoUrl: urlOrNull(r.athleteImage) },
      category: categoryOf(r) satisfies CategoryRef,
      distanceM: r.distanceM,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
    })),
    occupancyNow: slotOccupancy(capacity, slot, reserved(gymId, slot)),
  };
}

// Confirma a entrada. Só vale para check-in pendente, desta academia e dentro da janela.
export async function confirmCheckin(
  db: Db,
  input: { gymId: string; checkinId: string; actorId: string; now: Date },
): Promise<boolean> {
  const res = await db.execute(sql`
    WITH confirmed AS (
      UPDATE checkins
      SET status = 'confirmed', confirmed_at = ${ts(input.now)}, confirmed_by = ${input.actorId}::uuid,
          confirmation_method = 'manual', updated_at = ${ts(input.now)}
      WHERE id = ${input.checkinId}::uuid AND gym_id = ${input.gymId}::uuid
        AND status = 'pending' AND expires_at > ${ts(input.now)}
      RETURNING id, user_id, gym_id, local_date, confirmed_at
    )${onConfirmed('confirmed')}
    SELECT id FROM confirmed`);
  return res.rows.length > 0;
}

// Encerra um check-in pendente sem entrada (recusado pela recepção ou cancelado pelo atleta)
// e devolve a vaga do horário e o crédito avulso, num comando só. A recusa fica na auditoria.
export async function closePendingCheckin(
  db: Db,
  input: {
    checkinId: string;
    status: 'rejected' | 'canceled';
    now: Date;
    gymId?: string;
    userId?: string;
    reason?: string;
    actorId?: string;
  },
): Promise<boolean> {
  const scope = [
    input.gymId === undefined ? sql`` : sql` AND gym_id = ${input.gymId}::uuid`,
    input.userId === undefined ? sql`` : sql` AND user_id = ${input.userId}::uuid`,
  ];
  const audit =
    input.status === 'rejected' && input.actorId !== undefined
      ? sql`, audit AS (
          INSERT INTO audit_logs (id, actor_id, action, entity, entity_id)
          SELECT ${uuidv7()}::uuid, ${input.actorId}::uuid, 'checkin.rejected', 'checkin', id FROM done
          RETURNING 1
        )`
      : sql``;
  const res = await db.execute(sql`
    WITH done AS (
      UPDATE checkins
      SET status = ${input.status}::checkin_status, rejection_reason = ${input.reason ?? null},
          updated_at = ${ts(input.now)}
      WHERE id = ${input.checkinId}::uuid AND status = 'pending'${scope[0]}${scope[1]}
      RETURNING id, gym_id, slot_start, credit_id
    ),
    slot AS (
      UPDATE gym_slot_occupancy o SET used = o.used - 1
      FROM done WHERE o.gym_id = done.gym_id AND o.slot_start = done.slot_start
      RETURNING 1
    ),
    credit AS (
      UPDATE checkin_credits c SET quantity_used = c.quantity_used - 1, updated_at = ${ts(input.now)}
      FROM done WHERE c.id = done.credit_id
      RETURNING 1
    )${audit}
    SELECT id FROM done`);
  return res.rows.length > 0;
}

// ─── Expiração ────────────────────────────────────────────────────────────────

const CountRowSchema = z.object({ expired: z.coerce.number().int() });

// Pendentes que passaram da janela viram "expired" e devolvem vaga e crédito. Roda no cron
// do Worker e, antes de cada leitura, só no escopo lido (academia ou check-in).
export async function expireDueCheckins(
  db: Db,
  now: Date,
  scope: { gymId?: string; checkinId?: string } = {},
): Promise<number> {
  const filter = sql.join(
    [
      sql`status = 'pending' AND expires_at <= ${ts(now)}`,
      ...(scope.gymId === undefined ? [] : [sql`gym_id = ${scope.gymId}::uuid`]),
      ...(scope.checkinId === undefined ? [] : [sql`id = ${scope.checkinId}::uuid`]),
    ],
    sql` AND `,
  );
  const res = await db.execute(sql`
    WITH expired AS (
      UPDATE checkins SET status = 'expired', updated_at = ${ts(now)}
      WHERE ${filter}
      RETURNING gym_id, slot_start, credit_id
    ),
    slot AS (
      UPDATE gym_slot_occupancy o SET used = o.used - e.n
      FROM (SELECT gym_id, slot_start, count(*)::int AS n FROM expired GROUP BY 1, 2) e
      WHERE o.gym_id = e.gym_id AND o.slot_start = e.slot_start
      RETURNING 1
    ),
    credit AS (
      UPDATE checkin_credits c SET quantity_used = c.quantity_used - e.n, updated_at = ${ts(now)}
      FROM (
        SELECT credit_id, count(*)::int AS n FROM expired WHERE credit_id IS NOT NULL GROUP BY 1
      ) e
      WHERE c.id = e.credit_id
      RETURNING 1
    )
    SELECT count(*)::int AS expired FROM expired`);
  return CountRowSchema.parse(res.rows[0] ?? { expired: 0 }).expired;
}
