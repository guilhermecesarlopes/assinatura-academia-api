import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { UserRoleSchema } from '@assinatura-academia/contracts';
import { and, createDb, eq, schema } from '@assinatura-academia/db';
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';
import { uuidv7 } from 'uuidv7';
import type { Bindings, Deps, SessionUser } from './env';
import { appmaxFromEnv } from './services/appmax';

// Uma instância por requisição: no Workers os bindings só existem dentro do request.
export function createAuth(env: Bindings) {
  const db = createDb(env.DATABASE_URL);
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {};

  return betterAuth({
    appName: 'Assinatura Academia',
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.ALLOWED_ORIGIN],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    user: {
      additionalFields: {
        role: {
          type: ['athlete', 'gym_staff', 'admin'],
          required: false,
          defaultValue: 'athlete',
          input: false,
        },
        status: {
          type: ['active', 'blocked', 'deleted'],
          required: false,
          defaultValue: 'active',
          input: false,
        },
      },
    },
    emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128 },
    socialProviders: google,
    // App mobile: sessão por token no header Authorization (web continua com cookie).
    plugins: [bearer()],
    advanced: { database: { generateId: () => uuidv7() } },
    // Boas-vindas: entra na fila de e-mails (o cron envia).
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await db.insert(schema.emailOutbox).values({ kind: 'welcome', userId: user.id });
          },
        },
      },
    },
  });
}

const STATUSES = ['active', 'blocked', 'deleted'] as const;
const isStatus = (v: unknown): v is SessionUser['status'] =>
  typeof v === 'string' && (STATUSES as readonly string[]).includes(v);

export const defaultDeps: Deps = {
  appmax: appmaxFromEnv,
  async resolveSession(headers, env) {
    const session = await createAuth(env).api.getSession({ headers });
    if (!session) return null;
    const role = UserRoleSchema.safeParse(session.user.role);
    const status: unknown = session.user.status;
    if (!role.success || !isStatus(status)) return null;
    return { id: session.user.id, role: role.data, status };
  },
  async gymRoleOf(env, gymId, userId) {
    const db = createDb(env.DATABASE_URL);
    const [row] = await db
      .select({ role: schema.gymMembers.role })
      .from(schema.gymMembers)
      .where(and(eq(schema.gymMembers.gymId, gymId), eq(schema.gymMembers.userId, userId)));
    return row?.role ?? null;
  },
};
