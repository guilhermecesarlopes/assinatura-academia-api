import type {
  CreateWorkoutRequest,
  Workout,
  WorkoutsResponse,
} from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, desc, eq, gte, schema, sql } from '@assinatura-academia/db';
import { uuidv7 } from 'uuidv7';
import { localClock } from './capacity';
import { encodeOffsetCursor } from './pagination';
import { PLATFORM_TIMEZONE } from './payoutRules';

const { workouts, gyms, categories, modalities } = schema;

// Histórico de treinos do atleta: os de check-in confirmado e os lançados por ele.
// Dias contados no horário de Brasília. Sem dependência de HTTP.

const DAY_MS = 86_400_000;

const previousDay = (dateKey: string): string =>
  new Date(Date.parse(`${dateKey}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

// Dias seguidos com treino, terminando hoje (ou ontem, se ainda não treinou hoje).
export const streakDays = (trainedDays: ReadonlySet<string>, today: string): number => {
  let day = trainedDays.has(today) ? today : previousDay(today);
  let count = 0;
  while (trainedDays.has(day)) {
    count += 1;
    day = previousDay(day);
  }
  return count;
};

const localDate = sql<string>`to_char(${workouts.startedAt} AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM-DD')`;

export async function listWorkouts(
  db: Db,
  userId: string,
  page: { offset: number; limit: number },
  now: Date,
): Promise<WorkoutsResponse> {
  const today = localClock(now, PLATFORM_TIMEZONE).dateKey;
  // Janela para a sequência: 400 dias bastam para qualquer sequência realista.
  const since = new Date(now.getTime() - 400 * DAY_MS);

  const [rows, days] = await Promise.all([
    db
      .select({
        id: workouts.id,
        source: workouts.source,
        startedAt: workouts.startedAt,
        durationMin: workouts.durationMin,
        gymId: gyms.id,
        gymName: gyms.name,
        categoryId: categories.id,
        categoryName: categories.name,
        categoryRank: categories.rank,
        modality: modalities.name,
      })
      .from(workouts)
      .leftJoin(gyms, eq(gyms.id, workouts.gymId))
      .leftJoin(categories, eq(categories.id, gyms.categoryId))
      .leftJoin(modalities, eq(modalities.id, workouts.modalityId))
      .where(eq(workouts.userId, userId))
      .orderBy(desc(workouts.startedAt), desc(workouts.id))
      .limit(page.limit + 1)
      .offset(page.offset),
    db
      .selectDistinct({ day: localDate })
      .from(workouts)
      .where(and(eq(workouts.userId, userId), gte(workouts.startedAt, since))),
  ]);

  const trained = new Set(days.map((d) => d.day));
  const month = today.slice(0, 7);
  const items: Workout[] = rows.slice(0, page.limit).map((r) => ({
    id: r.id,
    source: r.source,
    startedAt: r.startedAt.toISOString(),
    durationMin: r.durationMin,
    gym:
      r.gymId && r.gymName && r.categoryId && r.categoryName && r.categoryRank !== null
        ? {
            id: r.gymId,
            name: r.gymName,
            category: { id: r.categoryId, name: r.categoryName, rank: r.categoryRank },
          }
        : null,
    modality: r.modality,
  }));

  return {
    items,
    nextCursor: rows.length > page.limit ? encodeOffsetCursor(page.offset + page.limit) : null,
    // Treinos no mês corrente (dias com treino; dois no mesmo dia contam 1).
    monthCount: [...trained].filter((d) => d.startsWith(month)).length,
    streakDays: streakDays(trained, today),
  };
}

export type CreateWorkoutResult =
  | { ok: true; workout: Workout }
  | { ok: false; reason: 'future' | 'too_old' | 'modality_not_found' };

const MAX_AGE_DAYS = 365;
const FUTURE_TOLERANCE_MS = 5 * 60_000;

export async function createManualWorkout(
  db: Db,
  userId: string,
  input: CreateWorkoutRequest,
  now: Date,
): Promise<CreateWorkoutResult> {
  const startedAt = new Date(input.startedAt);
  if (startedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS)
    return { ok: false, reason: 'future' };
  if (startedAt.getTime() < now.getTime() - MAX_AGE_DAYS * DAY_MS)
    return { ok: false, reason: 'too_old' };

  let modality: string | null = null;
  if (input.modalityId) {
    const [m] = await db
      .select({ name: modalities.name })
      .from(modalities)
      .where(eq(modalities.id, input.modalityId));
    if (!m) return { ok: false, reason: 'modality_not_found' };
    modality = m.name;
  }

  const id = uuidv7();
  await db.insert(workouts).values({
    id,
    userId,
    source: 'manual',
    startedAt,
    durationMin: input.durationMin,
    modalityId: input.modalityId ?? null,
    notes: input.notes ?? null,
  });
  return {
    ok: true,
    workout: {
      id,
      source: 'manual',
      startedAt: startedAt.toISOString(),
      durationMin: input.durationMin,
      gym: null,
      modality,
    },
  };
}
