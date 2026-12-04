import { createDb } from '@assinatura-academia/db';
import { createApp } from './app';
import type { Bindings } from './env';
import { expireDueCheckins } from './services/checkins';

const app = createApp();

export default {
  fetch: app.fetch,
  // Cron (wrangler.toml): expira check-ins pendentes fora da janela e devolve vagas e créditos.
  async scheduled(_controller: ScheduledController, env: Bindings, ctx: ExecutionContext) {
    ctx.waitUntil(expireDueCheckins(createDb(env.DATABASE_URL), new Date()));
  },
} satisfies ExportedHandler<Bindings>;
export type AppType = typeof app;
