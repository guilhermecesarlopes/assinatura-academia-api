import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import type { Env } from '../env';
import { listCategories, listModalities, listPlans } from '../services/catalog';

// Catálogo público (landing, cadastro e tela de planos): sem login.
export const catalog = new Hono<Env>()
  .get('/categories', async (c) => c.json(await listCategories(createDb(c.env.DATABASE_URL))))
  .get('/plans', async (c) => c.json(await listPlans(createDb(c.env.DATABASE_URL))))
  .get('/modalities', async (c) => c.json(await listModalities(createDb(c.env.DATABASE_URL))));
