import type { GymPhoto, GymPhotoType } from '@assinatura-academia/contracts';
import { MAX_GYM_PHOTO_BYTES, MAX_GYM_PHOTOS } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, desc, eq, inArray, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';

const { gymPhotos, auditLogs } = schema;

// Fotos da academia: arquivo no R2, referência no banco. O tipo vem dos bytes do arquivo
// (assinatura do formato), nunca do cabeçalho que o cliente manda.

export const photoPath = (id: string) => `/gym-photos/${id}`;

export function sniffImageType(bytes: Uint8Array): GymPhotoType | null {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((b, i) => at(i) === b)) return 'image/png';
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...Array.from(bytes.subarray(from, to)));
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function listGymPhotos(db: Db, gymIds: readonly string[]) {
  const byGym = new Map<string, GymPhoto[]>();
  if (gymIds.length === 0) return byGym;
  const rows = await db
    .select({ id: gymPhotos.id, gymId: gymPhotos.gymId, isFacade: gymPhotos.isFacade })
    .from(gymPhotos)
    .where(inArray(gymPhotos.gymId, [...gymIds]))
    .orderBy(desc(gymPhotos.isFacade), asc(gymPhotos.createdAt));
  for (const r of rows) {
    const list = byGym.get(r.gymId) ?? [];
    list.push({ id: r.id, path: photoPath(r.id), isFacade: r.isFacade });
    byGym.set(r.gymId, list);
  }
  return byGym;
}

// Só a foto de fachada de cada academia (miniatura da busca).
export async function facadePhotos(db: Db, gymIds: readonly string[]) {
  const byGym = new Map<string, GymPhoto>();
  if (gymIds.length === 0) return byGym;
  const rows = await db
    .select({ id: gymPhotos.id, gymId: gymPhotos.gymId })
    .from(gymPhotos)
    .where(and(inArray(gymPhotos.gymId, [...gymIds]), eq(gymPhotos.isFacade, true)));
  for (const r of rows) byGym.set(r.gymId, { id: r.id, path: photoPath(r.id), isFacade: true });
  return byGym;
}

// Marca a foto como fachada (e desmarca a anterior) com auditoria, numa transação.
export async function setFacadePhoto(
  db: Db,
  input: { gymId: string; photoId: string; actorId: string },
): Promise<GymPhoto | null> {
  const [photo] = await db
    .select({ id: gymPhotos.id })
    .from(gymPhotos)
    .where(and(eq(gymPhotos.id, input.photoId), eq(gymPhotos.gymId, input.gymId)));
  if (!photo) return null;
  await db.batch([
    db
      .update(gymPhotos)
      .set({ isFacade: false, updatedAt: new Date() })
      .where(and(eq(gymPhotos.gymId, input.gymId), eq(gymPhotos.isFacade, true))),
    db
      .update(gymPhotos)
      .set({ isFacade: true, updatedAt: new Date() })
      .where(eq(gymPhotos.id, input.photoId)),
    db.insert(auditLogs).values({
      actorId: input.actorId,
      action: 'gym.photo_facade_set',
      entity: 'gym',
      entityId: input.gymId,
      metadata: { photoId: input.photoId },
    }),
  ]);
  return { id: input.photoId, path: photoPath(input.photoId), isFacade: true };
}

export async function hasFacadePhoto(db: Db, gymId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: gymPhotos.id })
    .from(gymPhotos)
    .where(and(eq(gymPhotos.gymId, gymId), eq(gymPhotos.isFacade, true)))
    .limit(1);
  return Boolean(row);
}

export type PhotoRejection = 'invalid_type' | 'too_large' | 'empty';

// Conferência do arquivo antes de qualquer gravação.
export function checkPhoto(
  bytes: Uint8Array,
): { ok: true; contentType: GymPhotoType } | { ok: false; reason: PhotoRejection } {
  if (bytes.byteLength === 0) return { ok: false, reason: 'empty' };
  if (bytes.byteLength > MAX_GYM_PHOTO_BYTES) return { ok: false, reason: 'too_large' };
  const contentType = sniffImageType(bytes);
  return contentType ? { ok: true, contentType } : { ok: false, reason: 'invalid_type' };
}

export type AddPhotoResult =
  { ok: true; photo: GymPhoto } | { ok: false; reason: PhotoRejection | 'limit' };

export async function addGymPhoto(
  db: Db,
  bucket: R2Bucket,
  input: { gymId: string; bytes: Uint8Array; actorId: string },
): Promise<AddPhotoResult> {
  const checked = checkPhoto(input.bytes);
  if (!checked.ok) return checked;
  const { contentType } = checked;

  const id = uuidv7();
  const objectKey = `gyms/${input.gymId}/${id}`;
  await bucket.put(objectKey, input.bytes, { httpMetadata: { contentType } });

  // Insere só se a academia ainda tem vaga (limite conferido no mesmo comando).
  const inserted = await db.execute(sql`
    WITH ins AS (
      INSERT INTO gym_photos (id, gym_id, object_key, content_type, size_bytes, created_by)
      SELECT ${id}::uuid, ${input.gymId}::uuid, ${objectKey}, ${contentType},
             ${input.bytes.byteLength}, ${input.actorId}::uuid
      WHERE (SELECT count(*) FROM gym_photos WHERE gym_id = ${input.gymId}::uuid) < ${MAX_GYM_PHOTOS}
      RETURNING id
    ), audit AS (
      INSERT INTO audit_logs (id, actor_id, action, entity, entity_id, metadata)
      SELECT ${uuidv7()}::uuid, ${input.actorId}::uuid, 'gym.photo_added', 'gym', ${input.gymId}::uuid,
             jsonb_build_object('photoId', ins.id, 'contentType', ${contentType}::text,
                                'sizeBytes', ${input.bytes.byteLength}::int)
      FROM ins
    )
    SELECT id FROM ins
  `);
  if (inserted.rows.length === 0) {
    await bucket.delete(objectKey);
    return { ok: false, reason: 'limit' };
  }
  return { ok: true, photo: { id, path: photoPath(id), isFacade: false } };
}

export async function removeGymPhoto(
  db: Db,
  bucket: R2Bucket,
  input: { gymId: string; photoId: string; actorId: string },
): Promise<boolean> {
  const [photo] = await db
    .select({ objectKey: gymPhotos.objectKey })
    .from(gymPhotos)
    .where(and(eq(gymPhotos.id, input.photoId), eq(gymPhotos.gymId, input.gymId)));
  if (!photo) return false;
  await db.batch([
    db.delete(gymPhotos).where(eq(gymPhotos.id, input.photoId)),
    db.insert(auditLogs).values({
      actorId: input.actorId,
      action: 'gym.photo_removed',
      entity: 'gym',
      entityId: input.gymId,
      metadata: { photoId: input.photoId },
    }),
  ]);
  // Depois do banco: se o R2 falhar, sobra um arquivo órfão (inofensivo), nunca um link quebrado.
  await bucket.delete(photo.objectKey);
  return true;
}

export async function getPhotoObject(db: Db, bucket: R2Bucket, photoId: string) {
  const [photo] = await db
    .select({ objectKey: gymPhotos.objectKey, contentType: gymPhotos.contentType })
    .from(gymPhotos)
    .where(eq(gymPhotos.id, photoId));
  if (!photo) return null;
  const object = await bucket.get(photo.objectKey);
  if (!object) return null;
  return { body: object.body, contentType: photo.contentType, size: object.size };
}
