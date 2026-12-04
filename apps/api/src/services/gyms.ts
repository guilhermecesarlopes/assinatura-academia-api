import type {
  GymDetail,
  GymDetailQuery,
  GymSearchQuery,
  GymSearchResponse,
  GymSummary,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, eq, gte, inArray, lte, schema, sql } from '@assinatura-academia/db';
import type { GymCapacityInput } from './capacity';
import { facadePhotos, listGymPhotos } from './gymPhotos';
import {
  daySlotStarts,
  loadCapacityRules,
  loadReservedSlots,
  slotOccupancy,
  slotStartOf,
} from './capacity';
import { EARTH_RADIUS_M, boundingBox, distanceM } from './geo';
import { encodeOffsetCursor } from './pagination';

const { gyms, categories, gymModalities, modalities } = schema;

// Busca e detalhe de academias para o atleta. Só academias aprovadas aparecem.
// Sem dependência de HTTP.

const summaryColumns = {
  id: gyms.id,
  name: gyms.name,
  slug: gyms.slug,
  latitude: gyms.latitude,
  longitude: gyms.longitude,
  timezone: gyms.timezone,
  defaultHourlyCapacity: gyms.defaultHourlyCapacity,
  categoryId: categories.id,
  categoryName: categories.name,
  categoryRank: categories.rank,
};

async function modalitiesByGym(db: Db, gymIds: readonly string[]): Promise<Map<string, string[]>> {
  const byGym = new Map<string, string[]>();
  if (gymIds.length === 0) return byGym;
  const rows = await db
    .select({ gymId: gymModalities.gymId, name: modalities.name })
    .from(gymModalities)
    .innerJoin(modalities, eq(modalities.id, gymModalities.modalityId))
    .where(inArray(gymModalities.gymId, [...gymIds]))
    .orderBy(asc(modalities.name));
  for (const r of rows) byGym.set(r.gymId, [...(byGym.get(r.gymId) ?? []), r.name]);
  return byGym;
}

export async function searchGyms(
  db: Db,
  query: Omit<GymSearchQuery, 'cursor'>,
  offset: number,
  now: Date,
): Promise<GymSearchResponse> {
  const center = { lat: query.lat, lng: query.lng };
  const radiusM = query.radiusKm * 1000;
  const box = boundingBox(center, radiusM);

  // Distância exata calculada no banco (haversine), para filtrar e ordenar.
  const lat = sql`${query.lat}::double precision`;
  const lng = sql`${query.lng}::double precision`;
  const distance = sql<number>`(2 * ${EARTH_RADIUS_M} * asin(least(1, sqrt(
    power(sin(radians(${gyms.latitude} - ${lat}) / 2), 2)
    + cos(radians(${lat})) * cos(radians(${gyms.latitude}))
    * power(sin(radians(${gyms.longitude} - ${lng}) / 2), 2)))))`;

  const filters = [
    eq(gyms.status, 'approved'),
    gte(gyms.latitude, box.minLat),
    lte(gyms.latitude, box.maxLat),
    gte(gyms.longitude, box.minLng),
    lte(gyms.longitude, box.maxLng),
    sql`${distance} <= ${radiusM}`,
  ];
  if (query.categoryId) filters.push(eq(gyms.categoryId, query.categoryId));
  if (query.modalityId) {
    filters.push(
      sql`exists (select 1 from ${gymModalities} where ${gymModalities.gymId} = ${gyms.id} and ${gymModalities.modalityId} = ${query.modalityId})`,
    );
  }

  // Busca um a mais para saber se há próxima página.
  const rows = await db
    .select({ ...summaryColumns, distance })
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(and(...filters))
    .orderBy(distance, asc(gyms.id))
    .limit(query.limit + 1)
    .offset(offset);

  const page = rows.slice(0, query.limit);
  const ids = page.map((r) => r.id);
  const slot = slotStartOf(now);
  const [mods, rules, reserved, facades] = await Promise.all([
    modalitiesByGym(db, ids),
    loadCapacityRules(db, ids),
    loadReservedSlots(db, ids, [slot]),
    facadePhotos(db, ids),
  ]);

  const items: GymSummary[] = page.map((r) => {
    const capacity: GymCapacityInput = {
      timezone: r.timezone,
      defaultHourlyCapacity: r.defaultHourlyCapacity,
      rules: rules.get(r.id) ?? [],
    };
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
      latitude: r.latitude,
      longitude: r.longitude,
      distanceM: Math.round(Number(r.distance)),
      modalities: mods.get(r.id) ?? [],
      occupancyNow: slotOccupancy(capacity, slot, reserved(r.id, slot)),
      facadePhoto: facades.get(r.id) ?? null,
    };
  });

  return {
    items,
    nextCursor: rows.length > query.limit ? encodeOffsetCursor(offset + query.limit) : null,
  };
}

export async function getGymDetail(
  db: Db,
  gymId: string,
  from: GymDetailQuery,
  now: Date,
): Promise<GymDetail | null> {
  const [gym] = await db
    .select({
      ...summaryColumns,
      addressLine: gyms.addressLine,
      city: gyms.city,
      state: gyms.state,
      checkinRadiusM: gyms.checkinRadiusM,
    })
    .from(gyms)
    .innerJoin(categories, eq(categories.id, gyms.categoryId))
    .where(and(eq(gyms.id, gymId), eq(gyms.status, 'approved')));
  if (!gym) return null;

  const slots = daySlotStarts(now, gym.timezone);
  const current = slotStartOf(now);
  const [mods, rules, reserved, photos] = await Promise.all([
    modalitiesByGym(db, [gym.id]),
    loadCapacityRules(db, [gym.id]),
    loadReservedSlots(db, [gym.id], [...slots, current]),
    listGymPhotos(db, [gym.id]),
  ]);
  const capacity: GymCapacityInput = {
    timezone: gym.timezone,
    defaultHourlyCapacity: gym.defaultHourlyCapacity,
    rules: rules.get(gym.id) ?? [],
  };

  return {
    id: gym.id,
    name: gym.name,
    slug: gym.slug,
    category: { id: gym.categoryId, name: gym.categoryName, rank: gym.categoryRank },
    latitude: gym.latitude,
    longitude: gym.longitude,
    distanceM: Math.round(distanceM(from, { lat: gym.latitude, lng: gym.longitude })),
    modalities: mods.get(gym.id) ?? [],
    occupancyNow: slotOccupancy(capacity, current, reserved(gym.id, current)),
    addressLine: gym.addressLine,
    city: gym.city,
    state: gym.state,
    checkinRadiusM: gym.checkinRadiusM,
    todaySlots: slots.map((s) => slotOccupancy(capacity, s, reserved(gym.id, s))),
    photos: photos.get(gym.id) ?? [],
    facadePhoto: photos.get(gym.id)?.find((ph) => ph.isFacade) ?? null,
  };
}
