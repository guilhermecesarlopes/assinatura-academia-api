import type { GymMemberRole, MeResponse, Subscription } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, desc, eq, inArray, schema } from '@assinatura-academia/db';

const { users, subscriptions, plans, categories, gymMembers, gyms } = schema;

// Perfil do usuário logado. Sem dependência de HTTP.
export async function getMe(db: Db, userId: string): Promise<MeResponse | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return null;

  const [sub] = await db
    .select({ sub: subscriptions, plan: plans, category: categories })
    .from(subscriptions)
    .innerJoin(plans, eq(plans.id, subscriptions.planId))
    .innerJoin(categories, eq(categories.id, plans.categoryId))
    .where(
      and(
        eq(subscriptions.userId, userId),
        inArray(subscriptions.status, ['pending', 'active', 'past_due']),
      ),
    )
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  const memberships = await db
    .select({ id: gyms.id, name: gyms.name, role: gymMembers.role })
    .from(gymMembers)
    .innerJoin(gyms, eq(gyms.id, gymMembers.gymId))
    .where(eq(gymMembers.userId, userId));

  const subscription: Subscription | null = sub
    ? {
        id: sub.sub.id,
        status: sub.sub.status,
        plan: {
          id: sub.plan.id,
          name: sub.plan.name,
          category: { id: sub.category.id, name: sub.category.name, rank: sub.category.rank },
          priceCents: sub.plan.priceCents,
          interval: sub.plan.interval,
        },
        currentPeriodEnd: sub.sub.currentPeriodEnd?.toISOString() ?? null,
        canceledAt: sub.sub.canceledAt?.toISOString() ?? null,
      }
    : null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    hasHealthConsent: user.healthConsentAt !== null,
    subscription,
    gyms: memberships.map((m): { id: string; name: string; role: GymMemberRole } => m),
  };
}
