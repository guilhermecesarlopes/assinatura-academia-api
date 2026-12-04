import type {
  AdminPlan,
  AdminPlansResponse,
  Category,
  CreateCategoryRequest,
  CreatePlanRequest,
  UpdateCategoryRequest,
  UpdatePlanRequest,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { asc, desc, eq, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { pgErrorCode } from './checkins';

const { categories, plans, auditLogs } = schema;

// Gestão do catálogo pelo admin. Regras de preço no contrato (catalogAdmin.ts): preço de plano
// não muda depois de criado; o do avulso sim. Toda mudança vai para a auditoria no mesmo batch.

const categoryColumns = {
  id: categories.id,
  name: categories.name,
  rank: categories.rank,
  singleCheckinPriceCents: categories.singleCheckinPriceCents,
};

export type CategoryChangeResult =
  { ok: true; category: Category } | { ok: false; reason: 'not_found' | 'duplicate' };

export async function createCategory(
  db: Db,
  input: CreateCategoryRequest,
  actorId: string,
): Promise<CategoryChangeResult> {
  const id = uuidv7();
  try {
    await db.batch([
      db.insert(categories).values({ id, ...input }),
      db.insert(auditLogs).values({
        actorId,
        action: 'category.created',
        entity: 'category',
        entityId: id,
        metadata: { ...input },
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'duplicate' };
    throw err;
  }
  return { ok: true, category: { id, ...input } };
}

export async function updateCategory(
  db: Db,
  categoryId: string,
  input: UpdateCategoryRequest,
  actorId: string,
  now: Date,
): Promise<CategoryChangeResult> {
  const [before] = await db
    .select(categoryColumns)
    .from(categories)
    .where(eq(categories.id, categoryId));
  if (!before) return { ok: false, reason: 'not_found' };
  try {
    await db.batch([
      db
        .update(categories)
        .set({ ...input, updatedAt: now })
        .where(eq(categories.id, categoryId)),
      db.insert(auditLogs).values({
        actorId,
        action: 'category.updated',
        entity: 'category',
        entityId: categoryId,
        metadata: changes(before, input),
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'duplicate' };
    throw err;
  }
  return {
    ok: true,
    category: {
      ...before,
      name: input.name ?? before.name,
      singleCheckinPriceCents: input.singleCheckinPriceCents ?? before.singleCheckinPriceCents,
    },
  };
}

// Assinaturas vivas por plano (as que podem gerar cobrança).
const liveSubscriptions = sql<number>`(
  SELECT count(*)::int FROM subscriptions s
  WHERE s.plan_id = ${plans.id} AND s.status IN ('pending', 'active', 'past_due')
)`;

const planColumns = {
  id: plans.id,
  name: plans.name,
  priceCents: plans.priceCents,
  interval: plans.interval,
  active: plans.active,
  createdAt: plans.createdAt,
  liveSubscriptions,
  categoryId: categories.id,
  categoryName: categories.name,
  categoryRank: categories.rank,
};

type PlanRow = {
  id: string;
  name: string;
  priceCents: number;
  interval: AdminPlan['interval'];
  active: boolean;
  createdAt: Date;
  liveSubscriptions: number;
  categoryId: string;
  categoryName: string;
  categoryRank: number;
};

const toPlan = (r: PlanRow): AdminPlan => ({
  id: r.id,
  name: r.name,
  category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
  priceCents: r.priceCents,
  interval: r.interval,
  active: r.active,
  liveSubscriptions: Number(r.liveSubscriptions),
  createdAt: r.createdAt.toISOString(),
});

const selectPlans = (db: Db) =>
  db.select(planColumns).from(plans).innerJoin(categories, eq(categories.id, plans.categoryId));

// Todos os planos, inclusive os inativos (ativos primeiro).
export async function listAdminPlans(db: Db): Promise<AdminPlansResponse> {
  const rows = await selectPlans(db).orderBy(
    desc(plans.active),
    asc(categories.rank),
    asc(plans.priceCents),
  );
  return { items: rows.map(toPlan) };
}

async function getAdminPlan(db: Db, planId: string): Promise<AdminPlan | null> {
  const [row] = await selectPlans(db).where(eq(plans.id, planId));
  return row ? toPlan(row) : null;
}

export type PlanChangeResult =
  { ok: true; plan: AdminPlan } | { ok: false; reason: 'not_found' | 'category_not_found' };

export async function createPlan(
  db: Db,
  input: CreatePlanRequest,
  actorId: string,
): Promise<PlanChangeResult> {
  const [category] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, input.categoryId));
  if (!category) return { ok: false, reason: 'category_not_found' };
  const id = uuidv7();
  await db.batch([
    db.insert(plans).values({ id, ...input }),
    db.insert(auditLogs).values({
      actorId,
      action: 'plan.created',
      entity: 'plan',
      entityId: id,
      metadata: { ...input },
    }),
  ]);
  const plan = await getAdminPlan(db, id);
  if (!plan) throw new Error('Plano não encontrado após gravar');
  return { ok: true, plan };
}

export async function updatePlan(
  db: Db,
  planId: string,
  input: UpdatePlanRequest,
  actorId: string,
  now: Date,
): Promise<PlanChangeResult> {
  const [before] = await db
    .select({ name: plans.name, active: plans.active })
    .from(plans)
    .where(eq(plans.id, planId));
  if (!before) return { ok: false, reason: 'not_found' };
  await db.batch([
    db
      .update(plans)
      .set({ ...input, updatedAt: now })
      .where(eq(plans.id, planId)),
    db.insert(auditLogs).values({
      actorId,
      action: 'plan.updated',
      entity: 'plan',
      entityId: planId,
      metadata: changes(before, input),
    }),
  ]);
  const plan = await getAdminPlan(db, planId);
  if (!plan) return { ok: false, reason: 'not_found' };
  return { ok: true, plan };
}

// { campo: { de, para } } só do que mudou, para a auditoria (catálogo não tem dado pessoal).
function changes<T extends Record<string, unknown>>(
  before: T,
  input: { [K in keyof T]?: T[K] | undefined },
): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(input)) {
    const to = input[key];
    if (to !== undefined && to !== before[key]) out[key] = { from: before[key], to };
  }
  return out;
}
