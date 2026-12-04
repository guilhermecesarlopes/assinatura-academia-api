import type {
  ConsentKind,
  ConsentsResponse,
  UpdateConsentRequest,
} from '@assinatura-academia/contracts';
import {
  CONSENT_VERSIONS,
  ConsentKindSchema,
  REQUIRED_CONSENTS,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, eq, inArray, ne, schema, sql } from '@assinatura-academia/db';
import type { AppmaxClient } from './appmax';

const {
  users,
  userConsents,
  healthMetrics,
  workouts,
  pushTokens,
  sessions,
  accounts,
  verifications,
  gymMembers,
  subscriptions,
  auditLogs,
} = schema;

// LGPD (consentimento e exclusão de conta). Sem dependência de HTTP.

export async function getConsents(db: Db, userId: string): Promise<ConsentsResponse> {
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (kind) kind, version, granted, created_at
    FROM user_consents WHERE user_id = ${userId}::uuid
    ORDER BY kind, created_at DESC`);
  const latest = new Map<ConsentKind, { version: string; granted: boolean; at: Date }>();
  for (const r of rows.rows) {
    const kind = ConsentKindSchema.safeParse(r.kind);
    if (!kind.success) continue;
    latest.set(kind.data, {
      version: String(r.version),
      granted: r.granted === true,
      at: new Date(String(r.created_at)),
    });
  }
  const items = ConsentKindSchema.options.map((kind) => {
    const l = latest.get(kind);
    return {
      kind,
      currentVersion: CONSENT_VERSIONS[kind],
      granted: l?.granted ?? false,
      acceptedVersion: l?.granted ? l.version : null,
      updatedAt: l?.at.toISOString() ?? null,
    };
  });
  return {
    items,
    pending: REQUIRED_CONSENTS.filter((kind) => {
      const l = latest.get(kind);
      return !l?.granted || l.version !== CONSENT_VERSIONS[kind];
    }),
  };
}

export type ConsentResult =
  { ok: true; consents: ConsentsResponse } | { ok: false; reason: 'outdated_version' | 'required' };

// Aceite só na versão vigente. Termos e privacidade não se revogam: o caminho é excluir a conta.
// Revogar dados de saúde apaga as medidas guardadas (LGPD art. 8º §5º e art. 18).
export async function updateConsent(
  db: Db,
  userId: string,
  input: UpdateConsentRequest,
  now: Date,
): Promise<ConsentResult> {
  if (input.granted && input.version !== CONSENT_VERSIONS[input.kind]) {
    return { ok: false, reason: 'outdated_version' };
  }
  if (!input.granted && REQUIRED_CONSENTS.includes(input.kind)) {
    return { ok: false, reason: 'required' };
  }
  const record = db.insert(userConsents).values({
    userId,
    kind: input.kind,
    version: CONSENT_VERSIONS[input.kind],
    granted: input.granted,
    createdAt: now,
  });
  if (input.kind === 'health_data') {
    const flag = db
      .update(users)
      .set({ healthConsentAt: input.granted ? now : null, updatedAt: now })
      .where(eq(users.id, userId));
    if (input.granted) await db.batch([record, flag]);
    else
      await db.batch([
        record,
        flag,
        db.delete(healthMetrics).where(eq(healthMetrics.userId, userId)),
      ]);
  } else {
    await record;
  }
  return { ok: true, consents: await getConsents(db, userId) };
}

export type DeleteAccountResult =
  { ok: true } | { ok: false; reason: 'gym_owner' | 'payments_unavailable' };

// Exclusão de conta (LGPD art. 18, VI). A linha do usuário fica, anonimizada, porque pagamentos,
// check-ins e repasses precisam ser guardados (obrigação fiscal) e apontam para ela. Some tudo que
// identifica a pessoa ou não tem obrigação de guarda: dados de cadastro, saúde, treinos, aparelhos,
// sessões e senha. A recorrência na Appmax é cancelada antes.
export async function deleteAccount(
  db: Db,
  appmax: AppmaxClient | null,
  userId: string,
  now: Date,
): Promise<DeleteAccountResult> {
  const [owner] = await db
    .select({ gymId: gymMembers.gymId })
    .from(gymMembers)
    .where(and(eq(gymMembers.userId, userId), eq(gymMembers.role, 'owner')))
    .limit(1);
  if (owner) return { ok: false, reason: 'gym_owner' };

  const live = await db
    .select({ providerId: subscriptions.providerSubscriptionId })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.userId, userId),
        inArray(subscriptions.status, ['pending', 'active', 'past_due']),
        sql`${subscriptions.providerSubscriptionId} IS NOT NULL`,
        sql`${subscriptions.canceledAt} IS NULL`,
      ),
    );
  for (const sub of live) {
    if (!sub.providerId) continue;
    if (!appmax) return { ok: false, reason: 'payments_unavailable' };
    await appmax.cancelSubscription(Number(sub.providerId), 'Conta excluída pelo titular');
  }

  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  await db.batch([
    db
      .update(subscriptions)
      .set({ status: 'canceled', canceledAt: now, updatedAt: now })
      .where(
        and(
          eq(subscriptions.userId, userId),
          inArray(subscriptions.status, ['pending', 'active', 'past_due']),
        ),
      ),
    db.delete(healthMetrics).where(eq(healthMetrics.userId, userId)),
    db.delete(workouts).where(eq(workouts.userId, userId)),
    db.delete(pushTokens).where(eq(pushTokens.userId, userId)),
    db.delete(sessions).where(eq(sessions.userId, userId)),
    db.delete(accounts).where(eq(accounts.userId, userId)),
    db.delete(verifications).where(eq(verifications.identifier, user?.email ?? '')),
    db.delete(gymMembers).where(and(eq(gymMembers.userId, userId), ne(gymMembers.role, 'owner'))),
    db
      .update(users)
      .set({
        status: 'deleted',
        name: 'Conta excluída',
        email: `excluida+${userId}@excluida.invalid`,
        emailVerified: false,
        image: null,
        phone: null,
        document: null,
        birthDate: null,
        sex: null,
        healthConsentAt: null,
        providerCustomerId: null,
        pagarmeCustomerId: null,
        updatedAt: now,
      })
      .where(eq(users.id, userId)),
    db.insert(auditLogs).values({
      actorId: userId,
      action: 'user.deleted',
      entity: 'user',
      entityId: userId,
    }),
  ]);
  return { ok: true };
}
