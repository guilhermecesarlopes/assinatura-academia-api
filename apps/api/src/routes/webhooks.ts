import { createDb } from '@assinatura-academia/db';
import { Hono } from 'hono';
import type { Env } from '../env';
import {
  applyEvent,
  markProcessed,
  parseEvent,
  recordEvent,
  sha256Hex,
  verifySignature,
} from '../services/appmaxWebhooks';

// Webhooks de provedores externos. Sem sessão: a autenticidade vem da assinatura.
export const webhooks = new Hono<Env>().post('/appmax', async (c) => {
  const secret = c.env.APPMAX_WEBHOOK_SECRET;
  const body = await c.req.text();
  if (!secret || !(await verifySignature(secret, body, c.req.header('Signature')))) {
    return c.json({ error: { code: 'unauthorized', message: 'Assinatura inválida' } }, 401);
  }
  const event = parseEvent(body);
  // Formato desconhecido: aceita (2xx) para a Appmax não reenviar algo que nunca vamos entender.
  if (!event) return c.json({ ok: true, ignored: true });

  const db = createDb(c.env.DATABASE_URL);
  const key = await sha256Hex(body);
  if (!(await recordEvent(db, key, event))) return c.json({ ok: true, duplicate: true });

  const appmax = c.get('deps').appmax(c.env);
  if (!appmax) {
    await markProcessed(db, key, new Date(), 'Appmax sem credenciais');
    return c.json({ error: { code: 'unavailable', message: 'Pagamentos indisponíveis' } }, 503);
  }
  try {
    await applyEvent(db, appmax, event, new Date());
    await markProcessed(db, key, new Date(), null);
    return c.json({ ok: true });
  } catch (err) {
    // Sem detalhes na resposta; o erro fica no evento e o cron tenta de novo.
    await markProcessed(
      db,
      key,
      new Date(),
      err instanceof Error ? err.message.slice(0, 200) : 'erro',
    );
    return c.json({ error: { code: 'internal_error', message: 'Erro ao processar' } }, 500);
  }
});
