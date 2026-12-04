import { IdSchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { getPhotoObject } from '../services/gymPhotos';

// Foto da academia, pública (é a vitrine da academia). Cada foto tem id próprio e nunca muda:
// cache longo e imutável. Montado em /gym-photos.
export const gymPhotosPublic = new Hono<Env>().get(
  '/:photoId',
  validate('param', z.object({ photoId: IdSchema })),
  async (c) => {
    if (!c.env.PHOTOS) throw new ApiFailure(503, 'unavailable', 'Fotos indisponíveis no momento');
    const photo = await getPhotoObject(
      createDb(c.env.DATABASE_URL),
      c.env.PHOTOS,
      c.req.valid('param').photoId,
    );
    if (!photo) throw new HTTPException(404, { message: 'Foto não encontrada' });
    return c.body(photo.body, 200, {
      'content-type': photo.contentType,
      'content-length': String(photo.size),
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
  },
);
