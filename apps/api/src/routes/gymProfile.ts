import { IdSchema, UpdateGymProfileRequestSchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole, sessionUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { getGymProfile, updateGymProfile } from '../services/gymProfile';

// Perfil da academia. Montado em /gyms/:gymId/profile.
// Ver: toda a equipe. Alterar: dono e gestor (admin sempre).
const params = validate('param', z.object({ gymId: IdSchema }));
const notFound = () => new HTTPException(404, { message: 'Academia não encontrada' });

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
