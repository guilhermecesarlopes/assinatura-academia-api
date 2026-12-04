import type { IntegrationStatus } from '@assinatura-academia/contracts';
import {
  AdminGymsQuerySchema,
  CreatePayoutRuleRequestSchema,
  GymReviewDecisionSchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { AppmaxError, appmaxEnvironment, appmaxFromEnv } from '../services/appmax';
import { getGymForAdmin, listGymsForAdmin, reviewGym } from '../services/gymRegistration';
import { decodeOffsetCursor } from '../services/pagination';
import { createPayoutRule, listPayoutRules } from '../services/payoutRules';

const gymParam = validate('param', z.object({ gymId: IdSchema }));
const gymNotFound = () => new HTTPException(404, { message: 'Academia não encontrada' });

// Rotas do admin da plataforma. Todas exigem papel admin.
export const admin = new Hono<Env>()
  .use('*', requireRole('admin'))
  // Fila de análise e gestão das academias.
  .get('/gyms', validate('query', AdminGymsQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(await listGymsForAdmin(createDb(c.env.DATABASE_URL), query, offset));
  })
  .get('/gyms/:gymId', gymParam, async (c) => {
    const gym = await getGymForAdmin(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId);
    if (!gym) throw gymNotFound();
    return c.json(gym);
  })
  .post('/gyms/:gymId/review', gymParam, validate('json', GymReviewDecisionSchema), async (c) => {
    const db = createDb(c.env.DATABASE_URL);
    const { gymId } = c.req.valid('param');
    const result = await reviewGym(db, gymId, c.req.valid('json'), sessionUser(c).id, new Date());
    if (!result.ok) {
      if (result.reason === 'not_found') throw gymNotFound();
      if (result.reason === 'category_not_found') {
        throw new HTTPException(400, { message: 'categoryId: categoria não encontrada' });
      }
      throw new ApiFailure(
        409,
        'conflict',
        'Esta decisão não vale para o status atual da academia',
      );
    }
    const gym = await getGymForAdmin(db, gymId);
    if (!gym) throw gymNotFound();
    return c.json(gym);
  })
  .get('/payout-rules', async (c) => c.json(await listPayoutRules(createDb(c.env.DATABASE_URL))))
  .post('/payout-rules', validate('json', CreatePayoutRuleRequestSchema), async (c) => {
    const result = await createPayoutRule(
      createDb(c.env.DATABASE_URL),
      c.req.valid('json'),
      sessionUser(c).id,
      new Date(),
    );
    if (result.ok) return c.json(result.rule, 201);
    if (result.reason === 'category_not_found') {
      throw new HTTPException(404, { message: 'Categoria não encontrada' });
    }
    if (result.reason === 'duplicate') {
      throw new ApiFailure(409, 'conflict', 'Já existe regra desta categoria com essa data');
    }
    throw new HTTPException(400, { message: 'effectiveFrom: a vigência não pode ser no passado' });
  })
  .get('/integrations/appmax', async (c) => {
    const client = appmaxFromEnv(c.env);
    const body: IntegrationStatus = {
      provider: 'appmax',
      environment: appmaxEnvironment(c.env),
      configured: client !== null,
      authenticated: false,
      error: client ? null : 'APPMAX_CLIENT_ID/APPMAX_CLIENT_SECRET não configurados',
    };
    if (client) {
      try {
        await client.ping();
        body.authenticated = true;
      } catch (err) {
        body.error = err instanceof AppmaxError ? `${err.message} (${err.status})` : 'Erro de rede';
      }
    }
    return c.json(body);
  });
