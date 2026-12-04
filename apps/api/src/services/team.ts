import type {
  AddGymMemberRequest,
  GymMember,
  GymMemberRole,
  GymMembersResponse,
  GymStaffRole,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, eq, schema, sql } from '@assinatura-academia/db';
import { pgErrorCode } from './checkins';

const { gyms, gymMembers, users, auditLogs } = schema;

// Equipe da academia. Sem dependência de HTTP.
//
// - Só academia aprovada (ou suspensa) gerencia equipe: impede que um cadastro qualquer, ainda
//   pendente, sirva para testar se um e-mail tem conta.
// - Dono adiciona, troca e remove gestor e recepcionista; gestor só recepcionista. O dono não
//   sai nem muda de papel por aqui. Admin age como dono.
// - Auditoria sem e-mail (dado pessoal): só ids e papel.

export type ActorRole = GymMemberRole | 'admin';

const canManage = (actor: ActorRole, target: GymMemberRole): boolean =>
  target !== 'owner' &&
  (actor === 'admin' || actor === 'owner' || (actor === 'manager' && target === 'receptionist'));

export type TeamFailure =
  | 'gym_not_found'
  | 'gym_not_active'
  | 'user_not_found'
  | 'already_member'
  | 'member_not_found'
  | 'forbidden';
export type TeamResult<T> = { ok: true; value: T } | { ok: false; reason: TeamFailure };

async function gymStatus(db: Db, gymId: string): Promise<TeamFailure | null> {
  const [gym] = await db.select({ status: gyms.status }).from(gyms).where(eq(gyms.id, gymId));
  if (!gym) return 'gym_not_found';
  return gym.status === 'approved' || gym.status === 'suspended' ? null : 'gym_not_active';
}

const memberColumns = {
  userId: users.id,
  name: users.name,
  email: users.email,
  role: gymMembers.role,
  since: gymMembers.createdAt,
};

const toMember = (r: {
  userId: string;
  name: string;
  email: string;
  role: GymMemberRole;
  since: Date;
}): GymMember => ({ ...r, since: r.since.toISOString() });

const ROLE_ORDER = sql`CASE ${gymMembers.role} WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END`;

export async function listMembers(db: Db, gymId: string): Promise<GymMembersResponse> {
  const rows = await db
    .select(memberColumns)
    .from(gymMembers)
    .innerJoin(users, eq(users.id, gymMembers.userId))
    .where(eq(gymMembers.gymId, gymId))
    .orderBy(ROLE_ORDER, asc(users.name));
  return { items: rows.map(toMember) };
}

async function getMember(db: Db, gymId: string, userId: string): Promise<GymMember | null> {
  const [row] = await db
    .select(memberColumns)
    .from(gymMembers)
    .innerJoin(users, eq(users.id, gymMembers.userId))
    .where(and(eq(gymMembers.gymId, gymId), eq(gymMembers.userId, userId)));
  return row ? toMember(row) : null;
}

export async function addMember(
  db: Db,
  gymId: string,
  input: AddGymMemberRequest,
  actor: { id: string; role: ActorRole },
): Promise<TeamResult<GymMember>> {
  if (!canManage(actor.role, input.role)) return { ok: false, reason: 'forbidden' };
  const status = await gymStatus(db, gymId);
  if (status) return { ok: false, reason: status };
  const [user] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${input.email}`, eq(users.status, 'active')));
  if (!user) return { ok: false, reason: 'user_not_found' };
  try {
    await db.batch([
      db.insert(gymMembers).values({ gymId, userId: user.id, role: input.role }),
      db.insert(auditLogs).values({
        actorId: actor.id,
        action: 'gym.member_added',
        entity: 'gym',
        entityId: gymId,
        metadata: { userId: user.id, role: input.role },
      }),
    ]);
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'already_member' };
    throw err;
  }
  const member = await getMember(db, gymId, user.id);
  return member ? { ok: true, value: member } : { ok: false, reason: 'member_not_found' };
}

export async function changeMemberRole(
  db: Db,
  gymId: string,
  userId: string,
  role: GymStaffRole,
  actor: { id: string; role: ActorRole },
): Promise<TeamResult<GymMember>> {
  const current = await getMember(db, gymId, userId);
  if (!current) return { ok: false, reason: 'member_not_found' };
  // Trocar papel é decisão do dono: o gestor não promove nem rebaixa ninguém.
  if (actor.role === 'manager' || !canManage(actor.role, current.role)) {
    return { ok: false, reason: 'forbidden' };
  }
  if (current.role === role) return { ok: true, value: current };
  const status = await gymStatus(db, gymId);
  if (status) return { ok: false, reason: status };
  await db.batch([
    db
      .update(gymMembers)
      .set({ role })
      .where(and(eq(gymMembers.gymId, gymId), eq(gymMembers.userId, userId))),
    db.insert(auditLogs).values({
      actorId: actor.id,
      action: 'gym.member_role_changed',
      entity: 'gym',
      entityId: gymId,
      metadata: { userId, from: current.role, to: role },
    }),
  ]);
  return { ok: true, value: { ...current, role } };
}

export async function removeMember(
  db: Db,
  gymId: string,
  userId: string,
  actor: { id: string; role: ActorRole },
): Promise<TeamResult<null>> {
  const current = await getMember(db, gymId, userId);
  if (!current) return { ok: false, reason: 'member_not_found' };
  if (!canManage(actor.role, current.role)) return { ok: false, reason: 'forbidden' };
  await db.batch([
    db.delete(gymMembers).where(and(eq(gymMembers.gymId, gymId), eq(gymMembers.userId, userId))),
    db.insert(auditLogs).values({
      actorId: actor.id,
      action: 'gym.member_removed',
      entity: 'gym',
      entityId: gymId,
      metadata: { userId, role: current.role },
    }),
  ]);
  return { ok: true, value: null };
}
