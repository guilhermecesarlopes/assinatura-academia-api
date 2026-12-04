import type {
  CapacityDayRequest,
  DefaultCapacityRequest,
  GymCapacity,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, asc, eq, schema } from '@assinatura-academia/db';

const { gyms, gymCapacityRules, auditLogs } = schema;

// Configuração de capacidade pela equipe da academia. Sem dependência de HTTP.
// Reservas já feitas mantêm a capacidade gravada no slot; a mudança vale para os próximos.

const hhmm = (time: string): string => time.slice(0, 5);

export async function getGymCapacity(db: Db, gymId: string): Promise<GymCapacity | null> {
  const [gym] = await db
    .select({
      id: gyms.id,
      timezone: gyms.timezone,
      defaultHourlyCapacity: gyms.defaultHourlyCapacity,
    })
    .from(gyms)
    .where(eq(gyms.id, gymId));
  if (!gym) return null;

  const rules = await db
    .select()
    .from(gymCapacityRules)
    .where(eq(gymCapacityRules.gymId, gymId))
    .orderBy(asc(gymCapacityRules.weekday), asc(gymCapacityRules.startTime));

  return {
    gymId: gym.id,
    timezone: gym.timezone,
    defaultHourlyCapacity: gym.defaultHourlyCapacity,
    days: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      rules: rules
        .filter((r) => r.weekday === weekday)
        .map((r) => ({
          startTime: hhmm(r.startTime),
          endTime: hhmm(r.endTime),
          capacity: r.capacity,
        })),
    })),
  };
}

const gymExists = async (db: Db, gymId: string): Promise<boolean> =>
  (await db.select({ id: gyms.id }).from(gyms).where(eq(gyms.id, gymId))).length > 0;

// Substitui as faixas de um dia da semana. Apagar + inserir + auditoria numa transação só
// (batch do driver HTTP do Neon).
export async function replaceDayRules(
  db: Db,
  gymId: string,
  day: CapacityDayRequest,
  actorId: string,
): Promise<boolean> {
  if (!(await gymExists(db, gymId))) return false;
  const audit = db.insert(auditLogs).values({
    actorId,
    action: 'gym.capacity.day_replaced',
    entity: 'gym',
    entityId: gymId,
    metadata: { weekday: day.weekday, rules: day.rules },
  });
  const remove = db
    .delete(gymCapacityRules)
    .where(and(eq(gymCapacityRules.gymId, gymId), eq(gymCapacityRules.weekday, day.weekday)));
  if (day.rules.length === 0) {
    await db.batch([remove, audit]);
  } else {
    const insert = db
      .insert(gymCapacityRules)
      .values(day.rules.map((r) => ({ gymId, weekday: day.weekday, ...r })));
    await db.batch([remove, insert, audit]);
  }
  return true;
}

export async function setDefaultCapacity(
  db: Db,
  gymId: string,
  body: DefaultCapacityRequest,
  actorId: string,
): Promise<boolean> {
  if (!(await gymExists(db, gymId))) return false;
  await db.batch([
    db
      .update(gyms)
      .set({ defaultHourlyCapacity: body.defaultHourlyCapacity, updatedAt: new Date() })
      .where(eq(gyms.id, gymId)),
    db.insert(auditLogs).values({
      actorId,
      action: 'gym.capacity.default_changed',
      entity: 'gym',
      entityId: gymId,
      metadata: { defaultHourlyCapacity: body.defaultHourlyCapacity },
    }),
  ]);
  return true;
}
