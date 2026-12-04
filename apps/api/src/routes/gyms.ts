import {
  GymDetailQuerySchema,
  GymSearchQuerySchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { getGymDetail, searchGyms } from '../services/gyms';
import { decodeOffsetCursor } from '../services/pagination';

// Academias para o atleta logado: busca por proximidade (mapa) e detalhe com a lotação do dia.
export const gyms = new Hono<Env>()
  .get('/', requireAuth, validate('query', GymSearchQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    const page = await searchGyms(createDb(c.env.DATABASE_URL), query, offset, new Date());
    return c.json(page);
  })
  .get(
    '/:gymId',
    requireAuth,
    validate('param', z.object({ gymId: IdSchema })),
    validate('query', GymDetailQuerySchema),
    async (c) => {
      const { gymId } = c.req.valid('param');
      const gym = await getGymDetail(
        createDb(c.env.DATABASE_URL),
        gymId,
        c.req.valid('query'),
        new Date(),
      );
      if (!gym) throw new HTTPException(404, { message: 'Academia não encontrada' });
      return c.json(gym);
    },
  );
