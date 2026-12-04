import type {
  BodyMetric,
  BodyMetricsQuery,
  BodyMetricsResponse,
  CreateBodyMetricRequest,
} from '@assinatura-academia/contracts';
import { BodyFatMethodSchema } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, eq, gte, lte, schema } from '@assinatura-academia/db';

const { healthMetrics, users } = schema;

// Diário de saúde. Sem dependência de HTTP. Sem consentimento health_data, nada é lido nem gravado.

const MAX_POINTS = 500;
const DEFAULT_WINDOW_DAYS = 365;

type Row = typeof healthMetrics.$inferSelect;

const toMetric = (r: Row): BodyMetric => ({
  id: r.id,
  measuredAt: r.measuredAt.toISOString(),
  weightKg: Number(r.weightKg),
  heightCm: Number(r.heightCm),
  bmi: r.bmi === null ? null : Number(r.bmi),
  bodyFatPct: r.bodyFatPct === null ? null : Number(r.bodyFatPct),
  bodyFatMethod: BodyFatMethodSchema.safeParse(r.bodyFatMethod).data ?? null,
});

async function hasConsent(db: Db, userId: string): Promise<boolean> {
  const [u] = await db
    .select({ at: users.healthConsentAt })
    .from(users)
    .where(eq(users.id, userId));
  return Boolean(u?.at);
}

export type MetricsResult<T> =
  { ok: true; value: T } | { ok: false; reason: 'no_consent' | 'future' | 'not_found' };

export async function listBodyMetrics(
  db: Db,
  userId: string,
  q: BodyMetricsQuery,
  now: Date,
): Promise<MetricsResult<BodyMetricsResponse>> {
  if (!(await hasConsent(db, userId))) return { ok: false, reason: 'no_consent' };
  const from = q.from
    ? new Date(q.from)
    : new Date(now.getTime() - DEFAULT_WINDOW_DAYS * 86_400_000);
  const to = q.to ? new Date(q.to) : now;
  const rows = await db
    .select()
    .from(healthMetrics)
    .where(
      and(
        eq(healthMetrics.userId, userId),
        gte(healthMetrics.measuredAt, from),
        lte(healthMetrics.measuredAt, to),
      ),
    )
    .orderBy(asc(healthMetrics.measuredAt))
    .limit(MAX_POINTS);
  return { ok: true, value: { items: rows.map(toMetric) } };
}

export async function createBodyMetric(
  db: Db,
  userId: string,
  input: CreateBodyMetricRequest,
  now: Date,
): Promise<MetricsResult<BodyMetric>> {
  if (new Date(input.measuredAt).getTime() > now.getTime() + 5 * 60_000) {
    return { ok: false, reason: 'future' };
  }
  if (!(await hasConsent(db, userId))) return { ok: false, reason: 'no_consent' };
  const [row] = await db
    .insert(healthMetrics)
    .values({
      userId,
      measuredAt: new Date(input.measuredAt),
      weightKg: input.weightKg,
      heightCm: input.heightCm,
      bodyFatPct: input.bodyFatPct ?? null,
      bodyFatMethod: input.bodyFatPct === undefined ? null : (input.bodyFatMethod ?? 'reported'),
    })
    .returning();
  if (!row) throw new Error('Medida não gravada');
  return { ok: true, value: toMetric(row) };
}

export async function deleteBodyMetric(
  db: Db,
  userId: string,
  metricId: string,
): Promise<MetricsResult<null>> {
  const deleted = await db
    .delete(healthMetrics)
    .where(and(eq(healthMetrics.id, metricId), eq(healthMetrics.userId, userId)))
    .returning({ id: healthMetrics.id });
  return deleted.length > 0 ? { ok: true, value: null } : { ok: false, reason: 'not_found' };
}
