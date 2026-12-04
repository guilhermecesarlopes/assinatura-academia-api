import { IdSchema, RejectCheckinRequestSchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { closePendingCheckin, confirmCheckin, receptionQueue } from '../services/checkins';

// Recepção da academia. Montado em /gyms/:gymId/checkins. Toda a equipe confere e decide.
const staff = requireGymRole('owner', 'manager', 'receptionist');
const gymParam = validate('param', z.object({ gymId: IdSchema }));
const checkinParams = validate('param', z.object({ gymId: IdSchema, checkinId: IdSchema }));
const notPending = () =>
  new ApiFailure(
    409,
    'conflict',
    'Este check-in não está mais pendente (expirou ou já foi decidido)',
  );

export const gymCheckins = new Hono<Env>()
  .get('/queue', staff, gymParam, async (c) => {
    const body = await receptionQueue(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').gymId,
      new Date(),
    );
    if (!body) throw new HTTPException(404, { message: 'Academia não encontrada' });
    return c.json(body);
  })
  .post('/:checkinId/confirm', staff, checkinParams, async (c) => {
    const { gymId, checkinId } = c.req.valid('param');
    const ok = await confirmCheckin(createDb(c.env.DATABASE_URL), {
      gymId,
      checkinId,
      actorId: sessionUser(c).id,
      now: new Date(),
    });
    if (!ok) throw notPending();
    return c.json({ id: checkinId, status: 'confirmed' as const });
  })
  .post(
    '/:checkinId/reject',
    staff,
    checkinParams,
    validate('json', RejectCheckinRequestSchema),
    async (c) => {
      const { gymId, checkinId } = c.req.valid('param');
      const ok = await closePendingCheckin(createDb(c.env.DATABASE_URL), {
        checkinId,
        gymId,
        status: 'rejected',
        reason: c.req.valid('json').reason,
        actorId: sessionUser(c).id,
        now: new Date(),
      });
      if (!ok) throw notPending();
      return c.json({ id: checkinId, status: 'rejected' as const });
    },
  );
