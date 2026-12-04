import {
  GymDetailQuerySchema,
  GymRegistrationRequestSchema,
  GymSearchQuerySchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireAuth, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { registerGym } from '../services/gymRegistration';
import { getGymDetail, searchGyms } from '../services/gyms';
import { decodeOffsetCursor } from '../services/pagination';

// Academias para o atleta logado: busca por proximidade (mapa) e detalhe com a lotação do dia.
export const gyms = new Hono<Env>()
  // Cadastro de academia parceira: quem cadastra vira dono; fica pendente até o admin aprovar.
  .post('/register', requireAuth, validate('json', GymRegistrationRequestSchema), async (c) => {
    const result = await registerGym(
      createDb(c.env.DATABASE_URL),
      sessionUser(c).id,
      c.req.valid('json'),
    );
    if (result.ok) return c.json(result.gym, 201);
    if (result.reason === 'cnpj_taken') {
      throw new ApiFailure(409, 'conflict', 'Já existe uma academia cadastrada com este CNPJ');
    }
    throw new HTTPException(400, {
      message:
        result.reason === 'category_not_found'
          ? 'requestedCategoryId: categoria não encontrada'
          : 'modalityIds: modalidade não encontrada',
    });
  })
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
