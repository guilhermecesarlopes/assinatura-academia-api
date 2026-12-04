import type { GymProfile, UpdateGymProfileRequest } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { asc, eq, inArray, schema } from '@assinatura-academia/db';
import { listGymPhotos } from './gymPhotos';

const { gyms, categories, modalities, gymModalities, auditLogs } = schema;

// Perfil da academia para a equipe. Endereço e localização ficam de fora da edição (contrato).

export async function getGymProfile(db: Db, gymId: string): Promise<GymProfile | null> {
  const [gym] = await db
    .select({
      id: gyms.id,
      name: gyms.name,
      slug: gyms.slug,
      status: gyms.status,
      phone: gyms.phone,
      addressLine: gyms.addressLine,
      city: gyms.city,
      state: gyms.state,
      postalCode: gyms.postalCode,
      latitude: gyms.latitude,
      longitude: gyms.longitude,
      checkinRadiusM: gyms.checkinRadiusM,
      categoryId: categories.id,
      categoryName: categories.name,
      categoryRank: categories.rank,
    })
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(eq(gyms.id, gymId));
  if (!gym) return null;
  const [mods, photos] = await Promise.all([
    db
      .select({ id: modalities.id, name: modalities.name })
      .from(gymModalities)
      .innerJoin(modalities, eq(modalities.id, gymModalities.modalityId))
      .where(eq(gymModalities.gymId, gymId))
      .orderBy(asc(modalities.name)),
    listGymPhotos(db, [gymId]),
  ]);
  const { categoryId, categoryName, categoryRank, ...rest } = gym;
  return {
    ...rest,
    category: { id: categoryId, name: categoryName, rank: categoryRank },
    modalities: mods,
    photos: photos.get(gymId) ?? [],
  };
}

export type UpdateGymProfileResult =
  { ok: true; profile: GymProfile } | { ok: false; reason: 'not_found' | 'invalid_modality' };

export async function updateGymProfile(
  db: Db,
  gymId: string,
  input: UpdateGymProfileRequest,
  actorId: string,
  now: Date,
): Promise<UpdateGymProfileResult> {
  const [gym] = await db.select({ id: gyms.id }).from(gyms).where(eq(gyms.id, gymId));
  if (!gym) return { ok: false, reason: 'not_found' };

  const { modalityIds, ...fields } = input;
  const ids = modalityIds ? [...new Set(modalityIds)] : undefined;
  if (ids) {
    const found = await db
      .select({ id: modalities.id })
      .from(modalities)
      .where(inArray(modalities.id, ids));
    if (found.length !== ids.length) return { ok: false, reason: 'invalid_modality' };
  }

  // Auditoria com os nomes dos campos e as modalidades (ids); sem telefone nem outro dado.
  const changed = Object.keys(input);
  const audit = db.insert(auditLogs).values({
    actorId,
    action: 'gym.profile_updated',
    entity: 'gym',
    entityId: gymId,
    metadata: { fields: changed, ...(ids ? { modalityIds: ids } : {}) },
  });
  const update = db
    .update(gyms)
    .set({ ...fields, updatedAt: now })
    .where(eq(gyms.id, gymId));

  if (ids) {
    await db.batch([
      update,
      db.delete(gymModalities).where(eq(gymModalities.gymId, gymId)),
      db.insert(gymModalities).values(ids.map((modalityId) => ({ gymId, modalityId }))),
      audit,
    ]);
  } else {
    await db.batch([update, audit]);
  }

  const profile = await getGymProfile(db, gymId);
  if (!profile) return { ok: false, reason: 'not_found' };
  return { ok: true, profile };
}
