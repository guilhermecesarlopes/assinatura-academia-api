import {
  CapacityDayRequestSchema,
  DefaultCapacityRequestSchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole, sessionUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { getGymCapacity, replaceDayRules, setDefaultCapacity } from '../services/capacityConfig';

// Capacidade por hora da academia. Montado em /gyms/:gymId/capacity.
// Ver: toda a equipe. Alterar: dono e gestor (admin sempre).
const params = validate('param', z.object({ gymId: IdSchema }));
const notFound = () => new HTTPException(404, { message: 'Academia não encontrada' });

export const gymCapacity = new Hono<Env>()
  .get('/', requireGymRole('owner', 'manager', 'receptionist'), params, async (c) => {
    const body = await getGymCapacity(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId);
    if (!body) throw notFound();
    return c.json(body);
  })
  .put(
    '/day',
    requireGymRole('owner', 'manager'),
    params,
    validate('json', CapacityDayRequestSchema),
    async (c) => {
      const db = createDb(c.env.DATABASE_URL);
      const { gymId } = c.req.valid('param');
      if (!(await replaceDayRules(db, gymId, c.req.valid('json'), sessionUser(c).id))) {
        throw notFound();
      }
      return c.json(await getGymCapacity(db, gymId));
    },
  )
  .put(
    '/default',
    requireGymRole('owner', 'manager'),
    params,
    validate('json', DefaultCapacityRequestSchema),
    async (c) => {
      const db = createDb(c.env.DATABASE_URL);
      const { gymId } = c.req.valid('param');
      if (!(await setDefaultCapacity(db, gymId, c.req.valid('json'), sessionUser(c).id))) {
        throw notFound();
      }
      return c.json(await getGymCapacity(db, gymId));
    },
  );
