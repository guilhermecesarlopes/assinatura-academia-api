// Dados de referência do sistema. Idempotente: pode rodar quantas vezes quiser.
// Uso: pnpm db:seed            → categorias, modalidades e planos (todos os ambientes)
//      pnpm db:seed --sample   → também academias de exemplo (SÓ em dev; nunca em produção)
import { and, eq } from 'drizzle-orm';
import { createDb } from './index';
import { categories, gymModalities, gyms, modalities, plans } from './schema';

const url = process.env['DATABASE_URL'];
if (!url) {
  console.error('DATABASE_URL não definida.');
  process.exit(1);
}
const db = createDb(url);
const withSample = process.argv.includes('--sample');

// Preços provisórios (centavos): ajustar pelo painel do admin antes do lançamento.
const CATEGORIES = [
  { name: 'Bronze', rank: 1, singleCheckinPriceCents: 2500, planPriceCents: 8990 },
  { name: 'Prata', rank: 2, singleCheckinPriceCents: 3500, planPriceCents: 12990 },
  { name: 'Ouro', rank: 3, singleCheckinPriceCents: 5000, planPriceCents: 19990 },
];

const MODALITIES = [
  'Musculação',
  'Funcional',
  'Cross training',
  'Pilates',
  'Yoga',
  'Lutas',
  'Dança',
  'Natação',
  'Spinning',
];

const SAMPLE_GYMS = [
  {
    slug: 'iron-gym-pinheiros',
    name: 'Iron Gym Pinheiros',
    category: 'Prata',
    lat: -23.5666,
    lng: -46.6915,
    capacity: 30,
    mods: ['Musculação', 'Funcional'],
  },
  {
    slug: 'gold-club-jardins',
    name: 'Gold Club Jardins',
    category: 'Ouro',
    lat: -23.5672,
    lng: -46.6622,
    capacity: 20,
    mods: ['Musculação', 'Pilates'],
  },
  {
    slug: 'studio-forca-vila-madalena',
    name: 'Studio Força Vila Madalena',
    category: 'Bronze',
    lat: -23.5537,
    lng: -46.6908,
    capacity: 15,
    mods: ['Funcional', 'Spinning'],
  },
];

async function main(): Promise<void> {
  await db
    .insert(categories)
    .values(
      CATEGORIES.map(({ name, rank, singleCheckinPriceCents }) => ({
        name,
        rank,
        singleCheckinPriceCents,
      })),
    )
    .onConflictDoNothing({ target: categories.name });
  await db
    .insert(modalities)
    .values(MODALITIES.map((name) => ({ name })))
    .onConflictDoNothing({ target: modalities.name });

  const cats = await db.select().from(categories);
  const catByName = new Map(cats.map((c) => [c.name, c]));

  for (const c of CATEGORIES) {
    const cat = catByName.get(c.name);
    if (!cat) throw new Error(`Categoria ${c.name} não encontrada`);
    const name = `${c.name} Mensal`;
    const existing = await db
      .select({ id: plans.id })
      .from(plans)
      .where(and(eq(plans.name, name), eq(plans.categoryId, cat.id)));
    if (existing.length === 0) {
      await db
        .insert(plans)
        .values({ name, categoryId: cat.id, priceCents: c.planPriceCents, interval: 'monthly' });
    }
  }
  console.log(
    `Base: ${CATEGORIES.length} categorias, ${MODALITIES.length} modalidades, ${CATEGORIES.length} planos.`,
  );

  if (!withSample) return;

  const mods = await db.select().from(modalities);
  const modByName = new Map(mods.map((m) => [m.name, m.id]));
  for (const g of SAMPLE_GYMS) {
    const cat = catByName.get(g.category);
    if (!cat) throw new Error(`Categoria ${g.category} não encontrada`);
    const [row] = await db
      .insert(gyms)
      .values({
        slug: g.slug,
        name: g.name,
        categoryId: cat.id,
        status: 'approved',
        approvedAt: new Date(),
        // Recebedor fictício: academias de exemplo nunca recebem repasse.
        pagarmeRecipientId: `rp_sample_${g.slug}`,
        addressLine: '[Endereço de exemplo]',
        city: 'São Paulo',
        state: 'SP',
        postalCode: '05422000',
        latitude: g.lat,
        longitude: g.lng,
        defaultHourlyCapacity: g.capacity,
      })
      .onConflictDoNothing({ target: gyms.slug })
      .returning({ id: gyms.id });
    if (!row) continue;
    const links = g.mods
      .map((m) => modByName.get(m))
      .filter((id): id is string => id !== undefined)
      .map((modalityId) => ({ gymId: row.id, modalityId }));
    if (links.length > 0) await db.insert(gymModalities).values(links).onConflictDoNothing();
  }
  console.log(`Exemplo: ${SAMPLE_GYMS.length} academias aprovadas (só dev).`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
