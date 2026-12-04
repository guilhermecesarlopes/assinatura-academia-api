import type {
  CategoriesResponse,
  ModalitiesResponse,
  PlansResponse,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { asc, eq, schema } from '@assinatura-academia/db';

const { categories, modalities, plans } = schema;

// Catálogo público: categorias (com preço do check-in avulso), planos ativos e modalidades.

export async function listCategories(db: Db): Promise<CategoriesResponse> {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      rank: categories.rank,
      singleCheckinPriceCents: categories.singleCheckinPriceCents,
    })
    .from(categories)
    .orderBy(asc(categories.rank));
  return { items: rows };
}

export async function listPlans(db: Db): Promise<PlansResponse> {
  const rows = await db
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
    .where(eq(plans.active, true))
    .orderBy(asc(categories.rank), asc(plans.priceCents));
  return {
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      priceCents: r.priceCents,
      interval: r.interval,
      category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
    })),
  };
}

export async function listModalities(db: Db): Promise<ModalitiesResponse> {
  const rows = await db
    .select({ id: modalities.id, name: modalities.name })
    .from(modalities)
    .orderBy(asc(modalities.name));
  return { items: rows };
}
