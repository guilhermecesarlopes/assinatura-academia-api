import { CursorQuerySchema, IdSchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { decodeOffsetCursor } from '../services/pagination';
import { gymPayouts } from '../services/payouts';

// Extrato de repasses da academia. Montado em /gyms/:gymId/payouts. Só dono e gestor.
export const gymPayoutsRoutes = new Hono<Env>().get(
  '/',
  requireGymRole('owner', 'manager'),
  validate('param', z.object({ gymId: IdSchema })),
  validate('query', CursorQuerySchema),
  async (c) => {
    const { cursor, limit } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(
      await gymPayouts(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId, limit, offset),
    );
  },
);
