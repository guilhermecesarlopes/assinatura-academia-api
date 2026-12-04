import {
  GymPhotoSchema,
  IdSchema,
  MAX_GYM_PHOTO_BYTES,
  MAX_GYM_PHOTOS,
  UpdateGymProfileRequestSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import type { PhotoRejection } from '../services/gymPhotos';
import { addGymPhoto, checkPhoto, removeGymPhoto, setFacadePhoto } from '../services/gymPhotos';
import { getGymProfile, updateGymProfile } from '../services/gymProfile';

// Perfil da academia. Montado em /gyms/:gymId/profile.
// Ver: toda a equipe. Alterar: dono e gestor (admin sempre).
const params = validate('param', z.object({ gymId: IdSchema }));
const notFound = () => new HTTPException(404, { message: 'Academia não encontrada' });
const photoParams = validate('param', z.object({ gymId: IdSchema, photoId: IdSchema }));
const MB = MAX_GYM_PHOTO_BYTES / 1024 / 1024;
const tooLarge = () => new HTTPException(413, { message: `Foto maior que ${MB} MB` });
const rejectPhoto = (reason: PhotoRejection): never => {
  if (reason === 'too_large') throw tooLarge();
  throw new HTTPException(415, { message: 'Envie uma imagem JPEG, PNG ou WebP' });
};
const bucketOf = (bucket: R2Bucket | undefined) => {
  if (!bucket) throw new ApiFailure(503, 'unavailable', 'Fotos indisponíveis no momento');
  return bucket;
};

export const gymProfile = new Hono<Env>()
  .get('/', requireGymRole('owner', 'manager', 'receptionist'), params, async (c) => {
    const profile = await getGymProfile(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId);
    if (!profile) throw notFound();
    return c.json(profile);
  })
  .patch(
    '/',
    requireGymRole('owner', 'manager'),
    params,
    validate('json', UpdateGymProfileRequestSchema),
    async (c) => {
      const result = await updateGymProfile(
        createDb(c.env.DATABASE_URL),
        c.req.valid('param').gymId,
        c.req.valid('json'),
        sessionUser(c).id,
        new Date(),
      );
      if (result.ok) return c.json(result.profile);
      if (result.reason === 'not_found') throw notFound();
      throw new HTTPException(400, { message: 'modalityIds: modalidade inexistente' });
    },
  );

// Fotos da academia. Montado em /gyms/:gymId/photos (envio e remoção: dono e gestor).
export const gymPhotosTeam = new Hono<Env>()
  // Foto: o corpo da requisição é o próprio arquivo (JPEG, PNG ou WebP, até 2 MB).
  .post('/', requireGymRole('owner', 'manager'), params, async (c) => {
    const declared = Number(c.req.header('content-length') ?? '0');
    if (declared > MAX_GYM_PHOTO_BYTES) throw tooLarge();
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const checked = checkPhoto(bytes);
    if (!checked.ok) rejectPhoto(checked.reason);
    const bucket = bucketOf(c.env.PHOTOS);
    const result = await addGymPhoto(createDb(c.env.DATABASE_URL), bucket, {
      gymId: c.req.valid('param').gymId,
      bytes,
      actorId: sessionUser(c).id,
    });
    if (result.ok) return c.json(GymPhotoSchema.parse(result.photo), 201);
    if (result.reason === 'limit') {
      throw new ApiFailure(409, 'conflict', `Limite de ${MAX_GYM_PHOTOS} fotos atingido`);
    }
    return rejectPhoto(result.reason);
  })
  // Marca a foto como a fachada da academia (a anterior deixa de ser).
  .put('/:photoId/facade', requireGymRole('owner', 'manager'), photoParams, async (c) => {
    const { gymId, photoId } = c.req.valid('param');
    const photo = await setFacadePhoto(createDb(c.env.DATABASE_URL), {
      gymId,
      photoId,
      actorId: sessionUser(c).id,
    });
    if (!photo) throw new HTTPException(404, { message: 'Foto não encontrada' });
    return c.json(GymPhotoSchema.parse(photo));
  })
  .delete('/:photoId', requireGymRole('owner', 'manager'), photoParams, async (c) => {
    const bucket = bucketOf(c.env.PHOTOS);
    const { gymId, photoId } = c.req.valid('param');
    const removed = await removeGymPhoto(createDb(c.env.DATABASE_URL), bucket, {
      gymId,
      photoId,
      actorId: sessionUser(c).id,
    });
    if (!removed) throw new HTTPException(404, { message: 'Foto não encontrada' });
    return c.body(null, 204);
  });
