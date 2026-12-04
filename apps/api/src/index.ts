import { createDb } from '@assinatura-academia/db';
import { createApp } from './app';
import type { Bindings } from './env';
import { appmaxFromEnv } from './services/appmax';
import { retryPendingEvents } from './services/appmaxWebhooks';
import { sweepBilling } from './services/billing';
import { expireDueCheckins } from './services/checkins';
import { resendSender, sendPendingEmails } from './services/email';
import { errorFields, log } from './services/log';

const app = createApp();

export default {
  fetch: app.fetch,
  // Cron (wrangler.toml), a cada minuto:
  // - expira check-ins pendentes fora da janela e devolve vagas e créditos;
  // - assinaturas: fim do período após cancelamento, inadimplência, pendentes abandonadas;
  // - Pix vencidos; webhooks da Appmax que falharam; fila de e-mails.
  async scheduled(_controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    const db = createDb(env.DATABASE_URL);
    const now = new Date();
    const appmax = appmaxFromEnv(env);
    // Cada tarefa roda e falha sozinha; a falha vai para o log com o nome da tarefa.
    const tasks: [string, () => Promise<unknown>][] = [
      ['expire_checkins', () => expireDueCheckins(db, now)],
      ['sweep_billing', () => sweepBilling(db, now)],
      ['retry_webhooks', () => (appmax ? retryPendingEvents(db, appmax, now) : Promise.resolve())],
      [
        'send_emails',
        () =>
          sendPendingEmails(
            db,
            env,
            env.RESEND_API_KEY ? resendSender(env.RESEND_API_KEY) : null,
            now,
          ),
      ],
    ];
    ctx.waitUntil(
      Promise.all(
        tasks.map(([task, run]) =>
          run().catch((err: unknown) => log('error', 'cron.failed', { task, ...errorFields(err) })),
        ),
      ),
    );
  },
} satisfies ExportedHandler<Bindings>;
export type AppType = typeof app;
