import { describe, expect, it } from 'vitest';
import type { GymCapacityInput } from '../src/services/capacity';
import {
  capacityAt,
  daySlotStarts,
  localClock,
  slotOccupancy,
  slotStartOf,
} from '../src/services/capacity';
import { boundingBox, distanceM } from '../src/services/geo';
import { decodeOffsetCursor, encodeOffsetCursor } from '../src/services/pagination';

const SP = 'America/Sao_Paulo'; // UTC-3, sem horário de verão

// Segunda-feira, 7/12/2026. 10:00 UTC = 07:00 em São Paulo.
const at = (iso: string): Date => new Date(iso);

const gym = (rules: GymCapacityInput['rules'] = []): GymCapacityInput => ({
  timezone: SP,
  defaultHourlyCapacity: 30,
  rules,
});

describe('slots e relógio local', () => {
  it('trunca o instante para a hora cheia', () => {
    expect(slotStartOf(at('2026-12-07T10:47:12.345Z')).toISOString()).toBe(
      '2026-12-07T10:00:00.000Z',
    );
  });

  it('converte para data, dia da semana e hora no fuso da academia', () => {
    expect(localClock(at('2026-12-07T10:30:00Z'), SP)).toEqual({
      dateKey: '2026-12-07',
      weekday: 1,
      minutes: 7 * 60 + 30,
    });
    // 01:00 UTC de segunda ainda é domingo à noite em São Paulo.
    expect(localClock(at('2026-12-07T01:00:00Z'), SP).weekday).toBe(0);
  });

  it('lista as 24 horas do dia local, da meia-noite às 23h', () => {
    const slots = daySlotStarts(at('2026-12-07T15:20:00Z'), SP);
    expect(slots).toHaveLength(24);
    expect(slots[0]?.toISOString()).toBe('2026-12-07T03:00:00.000Z');
    expect(slots[23]?.toISOString()).toBe('2026-12-08T02:00:00.000Z');
  });

  it('respeita dias com mudança de horário (23 horas)', () => {
    // Início do horário de verão nos EUA em 2026: 8 de março.
    expect(daySlotStarts(at('2026-03-08T18:00:00Z'), 'America/New_York')).toHaveLength(23);
  });
});

describe('capacidade por regra', () => {
  const rules = [
    { weekday: 1, startTime: '06:00:00', endTime: '09:00:00', capacity: 50 },
    { weekday: 1, startTime: '22:00', endTime: '23:59', capacity: 0 },
  ];

  it('usa a regra da faixa e do dia da semana', () => {
    expect(capacityAt(gym(rules), at('2026-12-07T09:00:00Z'))).toBe(50); // 06:00
    expect(capacityAt(gym(rules), at('2026-12-07T11:00:00Z'))).toBe(50); // 08:00
  });

  it('volta para a capacidade padrão fora das faixas e em outros dias', () => {
    expect(capacityAt(gym(rules), at('2026-12-07T12:00:00Z'))).toBe(30); // 09:00 (fim exclusivo)
    expect(capacityAt(gym(rules), at('2026-12-08T10:00:00Z'))).toBe(30); // terça 07:00
  });

  it('faixa com capacidade 0 fecha o horário', () => {
    const slot = at('2026-12-08T01:00:00Z'); // segunda 22:00
    expect(slotOccupancy(gym(rules), slot)).toMatchObject({
      capacity: 0,
      used: 0,
      level: 'closed',
    });
  });
});

describe('ocupação do slot', () => {
  const slot = at('2026-12-07T10:00:00Z');

  it('sem reserva: livre, com a capacidade das regras', () => {
    expect(slotOccupancy(gym(), slot)).toEqual({
      slotStart: '2026-12-07T10:00:00.000Z',
      capacity: 30,
      used: 0,
      level: 'free',
    });
  });

  it('com reserva: vale a capacidade gravada no slot', () => {
    expect(slotOccupancy(gym(), slot, { capacity: 10, used: 8 })).toMatchObject({
      capacity: 10,
      used: 8,
      level: 'filling',
    });
    expect(slotOccupancy(gym(), slot, { capacity: 10, used: 10 }).level).toBe('full');
  });
});

describe('geometria', () => {
  const pinheiros = { lat: -23.5666, lng: -46.6915 };
  const jardins = { lat: -23.5672, lng: -46.6622 };

  it('calcula a distância em metros', () => {
    const d = distanceM(pinheiros, jardins);
    expect(d).toBeGreaterThan(2900);
    expect(d).toBeLessThan(3100);
    expect(distanceM(pinheiros, pinheiros)).toBe(0);
  });

  it('o retângulo de busca contém o círculo', () => {
    const box = boundingBox(pinheiros, 5000);
    expect(box.minLat).toBeLessThan(jardins.lat);
    expect(box.maxLat).toBeGreaterThan(jardins.lat);
    expect(box.minLng).toBeLessThan(jardins.lng);
    expect(box.maxLng).toBeGreaterThan(jardins.lng);
    expect(boundingBox({ lat: 90, lng: 0 }, 1000)).toMatchObject({ minLng: -180, maxLng: 180 });
  });
});

describe('cursor de paginação', () => {
  it('ida e volta', () => {
    expect(decodeOffsetCursor(encodeOffsetCursor(40))).toBe(40);
    expect(decodeOffsetCursor(undefined)).toBe(0);
  });

  it('rejeita cursor adulterado', () => {
    expect(decodeOffsetCursor('lixo')).toBeNull();
    expect(decodeOffsetCursor(btoa(JSON.stringify({ o: -1 })))).toBeNull();
    expect(decodeOffsetCursor(btoa(JSON.stringify({ o: 999999 })))).toBeNull();
    expect(decodeOffsetCursor(btoa('[]'))).toBeNull();
  });
});
