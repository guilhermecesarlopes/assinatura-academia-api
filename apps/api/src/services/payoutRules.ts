import type {
  CreatePayoutRuleRequest,
  PayoutRule,
  PayoutRulesResponse,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { asc, desc, eq, schema } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { localClock } from './capacity';
import { pgErrorCode } from './checkins';

const { payoutRules, categories, auditLogs } = schema;

// Valor de repasse por check-in, por categoria e com vigência. Sem dependência de HTTP.
// Regras não são editadas nem apagadas: uma mudança é uma regra nova com nova data.

export const PLATFORM_TIMEZONE = 'America/Sao_Paulo';

const columns = {
  id: payoutRules.id,
  amountPerCheckinCents: payoutRules.amountPerCheckinCents,
  effectiveFrom: payoutRules.effectiveFrom,
  createdAt: payoutRules.createdAt,
  categoryId: categories.id,
  categoryName: categories.name,
  categoryRank: categories.rank,
};

type Row = {
  id: string;
  amountPerCheckinCents: number;
  effectiveFrom: string;
  createdAt: Date;
  categoryId: string;
  categoryName: string;
  categoryRank: number;
};

const toRule = (r: Row): PayoutRule => ({
  id: r.id,
  category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
  amountPerCheckinCents: r.amountPerCheckinCents,
  effectiveFrom: r.effectiveFrom,
  createdAt: r.createdAt.toISOString(),
});

export async function listPayoutRules(db: Db): Promise<PayoutRulesResponse> {
  const rows = await db
    .select(columns)
    .from(payoutRules)
    .innerJoin(categories, eq(categories.id, payoutRules.categoryId))
    .orderBy(asc(categories.rank), desc(payoutRules.effectiveFrom));
  return { items: rows.map(toRule) };
}

export type CreatePayoutRuleResult =
  | { ok: true; rule: PayoutRule }
  | { ok: false; reason: 'past_date' | 'category_not_found' | 'duplicate' };

// Só vale de hoje em diante (horário de Brasília): não reescreve o passado.
export async function createPayoutRule(
  db: Db,
  input: CreatePayoutRuleRequest,
  actorId: string,
  now: Date,
): Promise<CreatePayoutRuleResult> {
  if (input.effectiveFrom < localClock(now, PLATFORM_TIMEZONE).dateKey) {
    return { ok: false, reason: 'past_date' };
  }
  const [category] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, input.categoryId));
  if (!category) return { ok: false, reason: 'category_not_found' };

  const id = uuidv7();
  try {
    await db.batch([
      db.insert(payoutRules).values({ id, ...input, createdBy: actorId }),
      db.insert(auditLogs).values({
        actorId,
        action: 'payout_rule.created',
        entity: 'payout_rule',
        entityId: id,
        metadata: { ...input },
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'duplicate' };
    throw err;
  }
  const [row] = await db
    .select(columns)
    .from(payoutRules)
    .innerJoin(categories, eq(categories.id, payoutRules.categoryId))
    .where(eq(payoutRules.id, id));
  if (!row) throw new Error('Regra de repasse não encontrada após gravar');
  return { ok: true, rule: toRule(row) };
}
