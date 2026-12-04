import type {
  AdminGymDetail,
  AdminGymsQuery,
  AdminGymsResponse,
  GymRegistrationRequest,
  GymRegistrationResponse,
  GymReviewDecision,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { asc, desc, eq, inArray, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { hasFacadePhoto } from './gymPhotos';
import { pgErrorCode } from './checkins';
import { encodeOffsetCursor } from './pagination';

const {
  gyms,
  categories,
  gymMembers,
  gymModalities,
  modalities,
  gymPayoutAccounts,
  auditLogs,
  emailOutbox,
} = schema;

// Cadastro da academia parceira (vira dona quem cadastra) e análise pelo admin.
// Sem dependência de HTTP. Dados bancários nunca vão para auditoria nem logs.

export const slugify = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

export type RegisterGymResult =
  | { ok: true; gym: GymRegistrationResponse }
  | { ok: false; reason: 'category_not_found' | 'modality_not_found' | 'cnpj_taken' };

export async function registerGym(
  db: Db,
  ownerId: string,
  input: GymRegistrationRequest,
): Promise<RegisterGymResult> {
  const [category] = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, input.requestedCategoryId));
  if (!category) return { ok: false, reason: 'category_not_found' };

  const modalityIds = [...new Set(input.modalityIds)];
  const found = await db
    .select({ id: modalities.id })
    .from(modalities)
    .where(inArray(modalities.id, modalityIds));
  if (found.length !== modalityIds.length) return { ok: false, reason: 'modality_not_found' };

  const [sameCnpj] = await db.select({ id: gyms.id }).from(gyms).where(eq(gyms.cnpj, input.cnpj));
  if (sameCnpj) return { ok: false, reason: 'cnpj_taken' };

  const id = uuidv7();
  const base = slugify(`${input.name} ${input.city}`) || 'academia';
  const [sameSlug] = await db.select({ id: gyms.id }).from(gyms).where(eq(gyms.slug, base));
  const slug = sameSlug ? `${base}-${id.slice(-6)}` : base;
  const { bankAccount, modalityIds: _ids, requestedCategoryId, ...gym } = input;

  try {
    await db.batch([
      db
        .insert(gyms)
        .values({ id, slug, categoryId: requestedCategoryId, status: 'pending', ...gym }),
      db.insert(gymMembers).values({ gymId: id, userId: ownerId, role: 'owner' }),
      db.insert(gymModalities).values(modalityIds.map((modalityId) => ({ gymId: id, modalityId }))),
      db.insert(gymPayoutAccounts).values({ gymId: id, ...bankAccount }),
      db.insert(auditLogs).values({
        actorId: ownerId,
        action: 'gym.registered',
        entity: 'gym',
        entityId: id,
        metadata: { requestedCategoryId },
      }),
      db.insert(emailOutbox).values({
        kind: 'gym_registered',
        userId: ownerId,
        data: { gymId: id, gymName: input.name },
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'cnpj_taken' };
    throw err;
  }
  return { ok: true, gym: { id, slug, status: 'pending' } };
}

// ─── Admin ────────────────────────────────────────────────────────────────────

const listColumns = {
  id: gyms.id,
  name: gyms.name,
  city: gyms.city,
  state: gyms.state,
  status: gyms.status,
  createdAt: gyms.createdAt,
  categoryId: categories.id,
  categoryName: categories.name,
  categoryRank: categories.rank,
};

const toListItem = (r: {
  id: string;
  name: string;
  city: string;
  state: string;
  status: AdminGymDetail['status'];
  createdAt: Date;
  categoryId: string;
  categoryName: string;
  categoryRank: number;
}) => ({
  id: r.id,
  name: r.name,
  city: r.city,
  state: r.state,
  status: r.status,
  category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
  createdAt: r.createdAt.toISOString(),
});

// Fila de análise: pendentes primeiro os mais antigos; demais status, os mais recentes.
export async function listGymsForAdmin(
  db: Db,
  query: Omit<AdminGymsQuery, 'cursor'>,
  offset: number,
): Promise<AdminGymsResponse> {
  const rows = await db
    .select(listColumns)
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(query.status ? eq(gyms.status, query.status) : undefined)
    .orderBy(query.status === 'pending' ? asc(gyms.createdAt) : desc(gyms.createdAt), asc(gyms.id))
    .limit(query.limit + 1)
    .offset(offset);
  return {
    items: rows.slice(0, query.limit).map(toListItem),
    nextCursor: rows.length > query.limit ? encodeOffsetCursor(offset + query.limit) : null,
  };
}

export const maskAccount = (account: string, digit: string): string =>
  `${'*'.repeat(Math.max(0, account.length - 3))}${account.slice(-3)}-${digit}`;

export async function getGymForAdmin(db: Db, gymId: string): Promise<AdminGymDetail | null> {
  const [row] = await db
    .select({
      ...listColumns,
      legalName: gyms.legalName,
      cnpj: gyms.cnpj,
      phone: gyms.phone,
      addressLine: gyms.addressLine,
      postalCode: gyms.postalCode,
      latitude: gyms.latitude,
      longitude: gyms.longitude,
      defaultHourlyCapacity: gyms.defaultHourlyCapacity,
      checkinRadiusM: gyms.checkinRadiusM,
      approvedAt: gyms.approvedAt,
    })
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(eq(gyms.id, gymId));
  if (!row) return null;
  const [mods, [account]] = await Promise.all([
    db
      .select({ name: modalities.name })
      .from(gymModalities)
      .innerJoin(modalities, eq(modalities.id, gymModalities.modalityId))
      .where(eq(gymModalities.gymId, gymId))
      .orderBy(asc(modalities.name)),
    db.select().from(gymPayoutAccounts).where(eq(gymPayoutAccounts.gymId, gymId)),
  ]);
  return {
    ...toListItem(row),
    legalName: row.legalName,
    cnpj: row.cnpj,
    phone: row.phone,
    addressLine: row.addressLine,
    postalCode: row.postalCode,
    latitude: row.latitude,
    longitude: row.longitude,
    defaultHourlyCapacity: row.defaultHourlyCapacity,
    checkinRadiusM: row.checkinRadiusM,
    modalities: mods.map((m) => m.name),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    payoutAccount: account
      ? {
          holderName: account.holderName,
          bankCode: account.bankCode,
          branch: account.branch,
          accountMasked: maskAccount(account.account, account.accountDigit),
          type: account.type,
        }
      : null,
  };
}

// De onde cada decisão pode partir.
const FROM_STATUS = {
  approve: ['pending', 'suspended', 'rejected'],
  reject: ['pending'],
  suspend: ['approved'],
} as const;

const TO_STATUS = { approve: 'approved', reject: 'rejected', suspend: 'suspended' } as const;
const EMAIL_KIND: Partial<Record<GymReviewDecision['decision'], string>> = {
  approve: 'gym_approved',
  reject: 'gym_rejected',
};

export type ReviewGymResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_found' | 'invalid_transition' | 'category_not_found' | 'facade_missing';
    };

// Muda o status e grava a auditoria num comando só (a auditoria só existe se a mudança valeu).
export async function reviewGym(
  db: Db,
  gymId: string,
  decision: GymReviewDecision,
  actorId: string,
  now: Date,
): Promise<ReviewGymResult> {
  const [gym] = await db.select({ status: gyms.status }).from(gyms).where(eq(gyms.id, gymId));
  if (!gym) return { ok: false, reason: 'not_found' };

  if (decision.decision === 'approve') {
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, decision.categoryId));
    if (!category) return { ok: false, reason: 'category_not_found' };
    // Foto da fachada é obrigatória: é a miniatura que o atleta vê no mapa e na lista.
    if (!(await hasFacadePhoto(db, gymId))) return { ok: false, reason: 'facade_missing' };
  }

  const from = FROM_STATUS[decision.decision];
  const at = sql`${now.toISOString()}::timestamptz`;
  const set =
    decision.decision === 'approve'
      ? sql`status = 'approved', category_id = ${decision.categoryId}::uuid, approved_at = ${at},
            approved_by = ${actorId}::uuid, updated_at = ${at}`
      : sql`status = ${TO_STATUS[decision.decision]}::gym_status, updated_at = ${at}`;
  const metadata =
    decision.decision === 'approve'
      ? { from: gym.status, categoryId: decision.categoryId }
      : { from: gym.status, reason: decision.reason };

  const res = await db.execute(sql`
    WITH changed AS (
      UPDATE gyms SET ${set}
      WHERE id = ${gymId}::uuid
        AND status IN (${sql.join(
          from.map((s) => sql`${s}::gym_status`),
          sql`, `,
        )})
      RETURNING id, name
    )
    , email AS (
      -- Aprovação e recusa avisam os donos por e-mail (suspensão é tratada pelo suporte).
      INSERT INTO email_outbox (id, kind, user_id, data)
      SELECT gen_random_uuid(), ${EMAIL_KIND[decision.decision] ?? null}::email_kind, m.user_id,
             jsonb_build_object('gymId', changed.id, 'gymName', changed.name,
                                'reason', ${decision.decision === 'reject' ? decision.reason : null}::text)
      FROM changed JOIN gym_members m ON m.gym_id = changed.id AND m.role = 'owner'
      WHERE ${EMAIL_KIND[decision.decision] ?? null}::text IS NOT NULL
    )
    INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, metadata)
    SELECT ${uuidv7()}::uuid, ${actorId}::uuid, ${`gym.${decision.decision}`}, 'gym', id,
           ${JSON.stringify(metadata)}::jsonb
    FROM changed
    RETURNING entity_id`);
  return res.rows.length > 0 ? { ok: true } : { ok: false, reason: 'invalid_transition' };
}
