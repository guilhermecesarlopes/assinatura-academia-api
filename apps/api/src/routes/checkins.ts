import { CreateCheckinRequestSchema, IdSchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { REFUSAL_MESSAGES } from '../services/checkinRules';
import {
  closePendingCheckin,
  createCheckin,
  getCheckin,
  latestCheckin,
} from '../services/checkins';

// Check-in do atleta. Recusa de regra de negócio = 422 com o código da recusa em error.code.
const params = validate('param', z.object({ checkinId: IdSchema }));
const notFound = () => new HTTPException(404, { message: 'Check-in não encontrado' });

export const checkins = new Hono<Env>()
  .post('/', requireRole('athlete'), validate('json', CreateCheckinRequestSchema), async (c) => {
    const result = await createCheckin(
      createDb(c.env.DATABASE_URL),
      sessionUser(c).id,
      c.req.valid('json'),
      new Date(),
    );
    if (!result.ok) throw new ApiFailure(422, result.code, REFUSAL_MESSAGES[result.code]);
    return c.json(result.checkin, 201);
  })
  // Antes de /:checkinId.
  .get('/current', requireRole('athlete'), async (c) =>
    c.json({
      checkin: await latestCheckin(createDb(c.env.DATABASE_URL), sessionUser(c).id, new Date()),
    }),
  )
  .get('/:checkinId', requireRole('athlete'), params, async (c) => {
    const body = await getCheckin(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').checkinId,
      sessionUser(c).id,
      new Date(),
    );
    if (!body) throw notFound();
    return c.json(body);
  })
  .post('/:checkinId/cancel', requireRole('athlete'), params, async (c) => {
    const db = createDb(c.env.DATABASE_URL);
    const { checkinId } = c.req.valid('param');
    const userId = sessionUser(c).id;
    const now = new Date();
    const closed = await closePendingCheckin(db, { checkinId, userId, status: 'canceled', now });
    const body = await getCheckin(db, checkinId, userId, now);
    if (!body) throw notFound();
    if (!closed) {
      throw new ApiFailure(409, 'conflict', 'Este check-in não está mais pendente');
    }
    return c.json(body);
  });
