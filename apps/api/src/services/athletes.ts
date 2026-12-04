import type {
  AdminAthleteDetail,
  AdminAthletesQuery,
  AdminAthletesResponse,
} from '@assinatura-academia/contracts';
import {
  CheckinSourceSchema,
  CheckinStatusSchema,
  PaymentKindSchema,
  PaymentStatusSchema,
  SubscriptionStatusSchema,
  UserStatusSchema,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { encodeOffsetCursor } from './pagination';

// Gestão de atletas pelo admin. Sem dependência de HTTP. Só o necessário para o suporte:
// nada de saúde, documento ou nascimento (LGPD). Contas excluídas (anonimizadas) não aparecem.

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number => Number(v ?? 0);
const iso = (v: unknown): string => new Date(str(v)).toISOString();
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v));

// %, _ e \ viram literais no ILIKE.
const likePattern = (q: string) => `%${q.replace(/[\%_]/g, (c) => `\${c}`)}%`;

const latestSubscription = sql`
  LEFT JOIN LATERAL (
    SELECT s.id AS sub_id, s.status AS sub_status, s.current_period_end, s.canceled_at,
      p.name AS plan_name,
      c.id AS category_id, c.name AS category_name, c.rank AS category_rank
    FROM subscriptions s
    JOIN plans p ON p.id = s.plan_id
    JOIN categories c ON c.id = p.category_id
    WHERE s.user_id = u.id
    ORDER BY s.created_at DESC
    LIMIT 1
  ) sub ON true`;

export async function listAthletes(
  db: Db,
  query: Omit<AdminAthletesQuery, 'cursor'>,
  offset: number,
): Promise<AdminAthletesResponse> {
  const search = query.q
    ? sql`AND (u.name ILIKE ${likePattern(query.q)} OR u.email ILIKE ${likePattern(query.q)})`
    : sql``;
  const status = query.status
    ? sql`AND u.status = ${query.status}`
    : sql`AND u.status <> 'deleted'`;
  const res = await db.execute(sql`
    SELECT u.id, u.name, u.email, u.status, u.created_at, sub.sub_status, sub.plan_name
    FROM users u
    ${latestSubscription}
    WHERE u.role = 'athlete' ${status} ${search}
    ORDER BY u.created_at DESC, u.id
    LIMIT ${query.limit + 1} OFFSET ${offset}`);
  const rows = res.rows;
  return {
    items: rows.slice(0, query.limit).map((r) => ({
      id: str(r.id),
      name: str(r.name),
      email: str(r.email),
      status: UserStatusSchema.parse(r.status),
      createdAt: iso(r.created_at),
      subscription:
        r.sub_status === null || r.sub_status === undefined
          ? null
          : { status: SubscriptionStatusSchema.parse(r.sub_status), planName: str(r.plan_name) },
    })),
    nextCursor: rows.length > query.limit ? encodeOffsetCursor(offset + query.limit) : null,
  };
}

export async function getAthlete(
  db: Db,
  userId: string,
  now: Date,
): Promise<AdminAthleteDetail | null> {
  const at = now.toISOString();
  const [userRes, credits, checkins, payments] = await Promise.all([
    db.execute(sql`
      SELECT u.id, u.name, u.email, u.status, u.created_at, sub.*
      FROM users u
      ${latestSubscription}
      WHERE u.id = ${userId}::uuid AND u.role = 'athlete' AND u.status <> 'deleted'`),
    db.execute(sql`
      SELECT cc.id, cc.quantity_total, cc.quantity_used, cc.expires_at,
        c.id AS category_id, c.name AS category_name, c.rank AS category_rank
      FROM checkin_credits cc
      JOIN categories c ON c.id = cc.category_id
      WHERE cc.user_id = ${userId}::uuid AND cc.expires_at > ${at}::timestamptz
        AND cc.quantity_used < cc.quantity_total
      ORDER BY cc.expires_at`),
    db.execute(sql`
      SELECT ch.id, ch.status, ch.source, ch.created_at, g.id AS gym_id, g.name AS gym_name
      FROM checkins ch
      JOIN gyms g ON g.id = ch.gym_id
      WHERE ch.user_id = ${userId}::uuid
      ORDER BY ch.created_at DESC
      LIMIT 20`),
    db.execute(sql`
      SELECT id, kind, method, status, amount_cents, paid_at, created_at
      FROM payments
      WHERE user_id = ${userId}::uuid
      ORDER BY created_at DESC
      LIMIT 20`),
  ]);
  const u = userRes.rows[0];
  if (!u) return null;
  return {
    id: str(u.id),
    name: str(u.name),
    email: str(u.email),
    status: UserStatusSchema.parse(u.status),
    createdAt: iso(u.created_at),
    subscription:
      u.plan_name === null || u.plan_name === undefined
        ? null
        : {
            id: str(u.sub_id),
            status: SubscriptionStatusSchema.parse(u.sub_status),
            planName: str(u.plan_name),
            category: {
              id: str(u.category_id),
              name: str(u.category_name),
              rank: num(u.category_rank),
            },
            currentPeriodEnd: isoOrNull(u.current_period_end),
            canceledAt: isoOrNull(u.canceled_at),
          },
    credits: credits.rows.map((c) => ({
      id: str(c.id),
      category: { id: str(c.category_id), name: str(c.category_name), rank: num(c.category_rank) },
      remaining: num(c.quantity_total) - num(c.quantity_used),
      total: num(c.quantity_total),
      expiresAt: iso(c.expires_at),
    })),
    recentCheckins: checkins.rows.map((c) => ({
      id: str(c.id),
      gym: { id: str(c.gym_id), name: str(c.gym_name) },
      status: CheckinStatusSchema.parse(c.status),
      source: CheckinSourceSchema.parse(c.source),
      createdAt: iso(c.created_at),
    })),
    recentPayments: payments.rows.map((p) => ({
      id: str(p.id),
      kind: PaymentKindSchema.parse(p.kind),
      method: str(p.method),
      status: PaymentStatusSchema.parse(p.status),
      amountCents: num(p.amount_cents),
      paidAt: isoOrNull(p.paid_at),
      createdAt: iso(p.created_at),
    })),
  };
}

export type AthleteStatusChange =
  { ok: true } | { ok: false; reason: 'not_found' | 'invalid_status' };

// Bloqueia (ativo -> bloqueado) ou desbloqueia (bloqueado -> ativo) num comando só: muda o
// status, encerra as sessões ao bloquear e grava a auditoria só se a mudança valeu.
export async function setAthleteBlocked(
  db: Db,
  input: { userId: string; blocked: boolean; reason?: string; actorId: string; now: Date },
): Promise<AthleteStatusChange> {
  const at = input.now.toISOString();
  const [from, to, action] = input.blocked
    ? (['active', 'blocked', 'user.blocked'] as const)
    : (['blocked', 'active', 'user.unblocked'] as const);
  const metadata = input.reason ? JSON.stringify({ reason: input.reason }) : null;
  const res = await db.execute(sql`
    WITH changed AS (
      UPDATE users SET status = ${to}, updated_at = ${at}::timestamptz
      WHERE id = ${input.userId}::uuid AND role = 'athlete' AND status = ${from}
      RETURNING id
    ), revoked AS (
      DELETE FROM sessions WHERE ${input.blocked} AND user_id IN (SELECT id FROM changed)
    ), audited AS (
      INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, metadata)
      SELECT ${uuidv7()}::uuid, ${input.actorId}::uuid, ${action}, 'user', changed.id,
        ${metadata}::jsonb
      FROM changed
    )
    SELECT (SELECT count(*) FROM changed) AS changed,
      (SELECT count(*) FROM users WHERE id = ${input.userId}::uuid AND role = 'athlete'
        AND status <> 'deleted') AS found`);
  const row = res.rows[0];
  if (num(row?.changed) > 0) return { ok: true };
  return { ok: false, reason: num(row?.found) > 0 ? 'invalid_status' : 'not_found' };
}
