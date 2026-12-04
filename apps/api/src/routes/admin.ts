import type { IntegrationStatus } from '@assinatura-academia/contracts';
import { Hono } from 'hono';
import type { Env } from '../env';
import { requireRole } from '../middleware/auth';
import { AppmaxError, appmaxEnvironment, appmaxFromEnv } from '../services/appmax';

// Rotas do admin da plataforma.
export const admin = new Hono<Env>().get(
  '/integrations/appmax',
  requireRole('admin'),
  async (c) => {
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
  },
);
