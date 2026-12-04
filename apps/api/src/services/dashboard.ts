import type { AdminDashboard } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { sql } from '@assinatura-academia/db';
import { PLATFORM_TIMEZONE } from './payoutRules';

// Números do painel do admin. Sem dependência de HTTP. Só contagens e somas (nada pessoal).
// "Hoje" e "mês" seguem o horário de Brasília.

const num = (v: unknown): number => Number(v ?? 0);

export async function adminDashboard(db: Db, now: Date): Promise<AdminDashboard> {
  const at = now.toISOString();
  const [totals, byCategory] = await Promise.all([
    db.execute(sql`
      WITH t AS (
        SELECT (${at}::timestamptz AT TIME ZONE ${PLATFORM_TIMEZONE})::date AS today,
          date_trunc('month', ${at}::timestamptz AT TIME ZONE ${PLATFORM_TIMEZONE}) AS month_start
      )
      SELECT
        (SELECT count(*) FROM subscriptions WHERE status = 'active') AS subs_active,
        (SELECT count(*) FROM subscriptions WHERE status = 'past_due') AS subs_past_due,
        (SELECT count(*) FROM users WHERE role = 'athlete') AS athletes_total,
        (SELECT count(*) FROM users WHERE role = 'athlete'
          AND created_at > ${at}::timestamptz - interval '30 days') AS athletes_new_30d,
        (SELECT count(*) FROM checkins, t WHERE status = 'confirmed' AND local_date = t.today)
          AS checkins_today,
        (SELECT count(*) FROM checkins, t WHERE status = 'confirmed'
          AND local_date > t.today - 30) AS checkins_30d,
        (SELECT count(*) FROM checkins WHERE status = 'pending'
          AND expires_at > ${at}::timestamptz) AS checkins_pending,
        (SELECT coalesce(sum(amount_cents), 0) FROM payments, t WHERE status = 'paid'
          AND paid_at AT TIME ZONE ${PLATFORM_TIMEZONE} >= t.month_start) AS revenue_mtd,
        (SELECT coalesce(sum(amount_cents), 0) FROM payments WHERE status = 'paid'
          AND paid_at > ${at}::timestamptz - interval '30 days') AS revenue_30d,
        (SELECT coalesce(sum(amount_cents), 0) FROM payout_entries
          WHERE status = 'accrued' AND payout_id IS NULL) AS payouts_accrued,
        (SELECT coalesce(sum(total_cents), 0) FROM payouts
          WHERE status IN ('open', 'processing', 'failed')) AS payouts_to_pay,
        (SELECT count(*) FROM payouts WHERE status IN ('open', 'processing', 'failed'))
          AS payouts_to_pay_count,
        (SELECT count(*) FROM gyms WHERE status = 'approved') AS gyms_approved,
        (SELECT count(*) FROM gyms WHERE status = 'pending') AS gyms_pending`),
    db.execute(sql`
      SELECT c.id, c.name, c.rank, count(s.id) AS active
      FROM categories c
      LEFT JOIN plans p ON p.category_id = c.id
      LEFT JOIN subscriptions s ON s.plan_id = p.id AND s.status = 'active'
      GROUP BY c.id, c.name, c.rank
      ORDER BY c.rank`),
  ]);
  const r = totals.rows[0] ?? {};
  return {
    generatedAt: at,
    subscribers: {
      active: num(r.subs_active),
      pastDue: num(r.subs_past_due),
      byCategory: byCategory.rows.map((c) => ({
        category: { id: String(c.id), name: String(c.name), rank: num(c.rank) },
        active: num(c.active),
      })),
    },
    athletes: { total: num(r.athletes_total), newLast30Days: num(r.athletes_new_30d) },
    checkins: {
      confirmedToday: num(r.checkins_today),
      confirmedLast30Days: num(r.checkins_30d),
      pendingNow: num(r.checkins_pending),
    },
    revenue: { monthToDateCents: num(r.revenue_mtd), last30DaysCents: num(r.revenue_30d) },
    payouts: {
      accruedCents: num(r.payouts_accrued),
      toPayCents: num(r.payouts_to_pay),
      toPayCount: num(r.payouts_to_pay_count),
    },
    gyms: { approved: num(r.gyms_approved), pending: num(r.gyms_pending) },
  };
}
