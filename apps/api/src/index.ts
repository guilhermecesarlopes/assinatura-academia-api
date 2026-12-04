import { createDb } from '@assinatura-academia/db';
import { createApp } from './app';
import type { Bindings } from './env';
import { appmaxFromEnv } from './services/appmax';
import { retryPendingEvents } from './services/appmaxWebhooks';
import { sweepBilling } from './services/billing';
import { expireDueCheckins } from './services/checkins';

const app = createApp();

export default {
  fetch: app.fetch,
  // Cron (wrangler.toml), a cada minuto:
  // - expira check-ins pendentes fora da janela e devolve vagas e créditos;
  // - assinaturas: fim do período após cancelamento, inadimplência, pendentes abandonadas;
  // - Pix vencidos; webhooks da Appmax que falharam.
  async scheduled(_controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    const db = createDb(env.DATABASE_URL);
    const now = new Date();
    const appmax = appmaxFromEnv(env);
    ctx.waitUntil(
      Promise.all([
        expireDueCheckins(db, now),
        sweepBilling(db, now),
        appmax ? retryPendingEvents(db, appmax, now) : Promise.resolve(),
      ]),
    );
  },
} satisfies ExportedHandler<Bindings>;
export type AppType = typeof app;
