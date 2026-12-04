import type { SlotOccupancy } from '@assinatura-academia/contracts';
import { occupancyLevel } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { and, inArray, schema } from '@assinatura-academia/db';

const { gymCapacityRules, gymSlotOccupancy } = schema;

// Capacidade e ocupação por slot de 1h. Sem dependência de HTTP.
//
// Regras: cada academia tem uma capacidade padrão por hora (default_hourly_capacity) e pode ter
// regras por dia da semana e faixa de horário (no fuso da academia). Uma regra com capacidade 0
// fecha a faixa. O slot vale pela hora em que começa: das 07:00 às 07:59 conta a regra das 07:00.

export type CapacityRule = {
  weekday: number; // 0 = domingo
  startTime: string; // "HH:MM" ou "HH:MM:SS"
  endTime: string;
  capacity: number;
};

export type GymCapacityInput = {
  timezone: string;
  defaultHourlyCapacity: number;
  rules: readonly CapacityRule[];
};

export type LocalClock = {
  dateKey: string; // AAAA-MM-DD no fuso da academia
  weekday: number;
  minutes: number; // minutos desde a meia-noite local
};

const HOUR_MS = 60 * 60 * 1000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const toMinutes = (time: string): number => {
  const [h = '0', m = '0'] = time.split(':');
  return Number(h) * 60 + Number(m);
};

// Início do slot de 1h que contém o instante (o banco exige slot_start em hora cheia).
export const slotStartOf = (at: Date): Date =>
  new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
};

// Data, dia da semana e hora locais do instante no fuso dado (ex.: America/Sao_Paulo).
export const localClock = (at: Date, timeZone: string): LocalClock => {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    dateKey: `${parts['year']}-${parts['month']}-${parts['day']}`,
    weekday: WEEKDAYS.indexOf(parts['weekday'] ?? ''),
    minutes: Number(parts['hour']) * 60 + Number(parts['minute']),
  };
};

// Capacidade do slot que começa em `slotStart`: a regra da faixa, ou a capacidade padrão.
export const capacityAt = (gym: GymCapacityInput, slotStart: Date): number => {
  const { weekday, minutes } = localClock(slotStart, gym.timezone);
  const rule = gym.rules.find(
    (r) =>
      r.weekday === weekday && toMinutes(r.startTime) <= minutes && minutes < toMinutes(r.endTime),
  );
  return rule ? rule.capacity : gym.defaultHourlyCapacity;
};

// Slots de 1h do dia local que contém `at`, em ordem. Funciona também em dias com mudança de
// horário (23 ou 25 slots), porque percorre as horas reais e filtra pela data local.
export const daySlotStarts = (at: Date, timeZone: string): Date[] => {
  const today = localClock(at, timeZone).dateKey;
  const first = slotStartOf(at).getTime() - 26 * HOUR_MS;
  const slots: Date[] = [];
  for (let t = first; t <= first + 52 * HOUR_MS; t += HOUR_MS) {
    const d = new Date(t);
    if (localClock(d, timeZone).dateKey === today) slots.push(d);
  }
  return slots;
};

// Ocupação de um slot. Se já houve reserva, vale a capacidade gravada no slot (é ela que o
// check-in respeita); senão, a capacidade calculada pelas regras.
export const slotOccupancy = (
  gym: GymCapacityInput,
  slotStart: Date,
  reserved?: { capacity: number; used: number },
): SlotOccupancy => {
  const capacity = reserved?.capacity ?? capacityAt(gym, slotStart);
  const used = reserved?.used ?? 0;
  return {
    slotStart: slotStart.toISOString(),
    capacity,
    used,
    level: occupancyLevel(used, capacity),
  };
};

// ─── Leitura no banco ─────────────────────────────────────────────────────────

export async function loadCapacityRules(
  db: Db,
  gymIds: readonly string[],
): Promise<Map<string, CapacityRule[]>> {
  const byGym = new Map<string, CapacityRule[]>();
  if (gymIds.length === 0) return byGym;
  const rows = await db
    .select({
      gymId: gymCapacityRules.gymId,
      weekday: gymCapacityRules.weekday,
      startTime: gymCapacityRules.startTime,
      endTime: gymCapacityRules.endTime,
      capacity: gymCapacityRules.capacity,
    })
    .from(gymCapacityRules)
    .where(inArray(gymCapacityRules.gymId, [...gymIds]));
  for (const { gymId, ...rule } of rows) {
    const list = byGym.get(gymId) ?? [];
    list.push(rule);
    byGym.set(gymId, list);
  }
  return byGym;
}

const occupancyKey = (gymId: string, slotStart: Date): string => `${gymId}|${slotStart.getTime()}`;

// Reservas já feitas nos slots pedidos, indexadas por academia + início do slot.
export async function loadReservedSlots(
  db: Db,
  gymIds: readonly string[],
  slotStarts: readonly Date[],
): Promise<(gymId: string, slotStart: Date) => { capacity: number; used: number } | undefined> {
  const found = new Map<string, { capacity: number; used: number }>();
  if (gymIds.length > 0 && slotStarts.length > 0) {
    const rows = await db
      .select()
      .from(gymSlotOccupancy)
      .where(
        and(
          inArray(gymSlotOccupancy.gymId, [...gymIds]),
          inArray(gymSlotOccupancy.slotStart, [...slotStarts]),
        ),
      );
    for (const r of rows) {
      found.set(occupancyKey(r.gymId, r.slotStart), { capacity: r.capacity, used: r.used });
    }
  }
  return (gymId, slotStart) => found.get(occupancyKey(gymId, slotStart));
}
