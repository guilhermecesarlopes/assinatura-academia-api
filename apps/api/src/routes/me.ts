import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Env } from '../env';
import { requireAuth, sessionUser } from '../middleware/auth';
import { getMe } from '../services/me';

export const me = new Hono<Env>().get('/', requireAuth, async (c) => {
  const user = sessionUser(c);
  const body = await getMe(createDb(c.env.DATABASE_URL), user.id);
  if (!body) throw new HTTPException(404, { message: 'Usuário não encontrado' });
  return c.json(body);
});
