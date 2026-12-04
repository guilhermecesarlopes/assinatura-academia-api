import { CreateWorkoutRequestSchema, WorkoutsQuerySchema } from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Env } from '../env';
import { requireAuth, sessionUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { getMe } from '../services/me';
import { decodeOffsetCursor } from '../services/pagination';
import { createManualWorkout, listWorkouts } from '../services/workouts';

const WORKOUT_ERRORS = {
  future: 'startedAt: o treino não pode ser no futuro',
  too_old: 'startedAt: só é possível lançar treinos do último ano',
  modality_not_found: 'modalityId: modalidade não encontrada',
} as const;

export const me = new Hono<Env>()
  .get('/', requireAuth, async (c) => {
    const user = sessionUser(c);
    const body = await getMe(createDb(c.env.DATABASE_URL), user.id);
    if (!body) throw new HTTPException(404, { message: 'Usuário não encontrado' });
    return c.json(body);
  })
  // Histórico de treinos do usuário logado, do mais recente para o mais antigo.
  .get('/workouts', requireAuth, validate('query', WorkoutsQuerySchema), async (c) => {
    const { cursor, limit } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    const body = await listWorkouts(
      createDb(c.env.DATABASE_URL),
      sessionUser(c).id,
      { offset, limit },
      new Date(),
    );
    return c.json(body);
  })
  .post('/workouts', requireAuth, validate('json', CreateWorkoutRequestSchema), async (c) => {
    const result = await createManualWorkout(
      createDb(c.env.DATABASE_URL),
      sessionUser(c).id,
      c.req.valid('json'),
      new Date(),
    );
    if (!result.ok) throw new HTTPException(400, { message: WORKOUT_ERRORS[result.reason] });
    return c.json(result.workout, 201);
  });
