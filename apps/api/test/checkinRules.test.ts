import { describe, expect, it } from 'vitest';
import type { CreditEntitlement, SubscriptionEntitlement } from '../src/services/checkinRules';
import { checkGeofence, chooseEntitlement } from '../src/services/checkinRules';
import { pgErrorCode } from '../src/services/checkins';

const gym = { latitude: -23.55, longitude: -46.63, checkinRadiusM: 150 };
// 0,0015 grau de latitude ≈ 167 m ao norte da academia.
const at = (accuracyM: number, isMockLocation = false) =>
  checkGeofence({ gym, latitude: -23.5485, longitude: -46.63, accuracyM, isMockLocation });

describe('geofence', () => {
  it('dentro do raio', () => {
    expect(
      checkGeofence({
        gym,
        latitude: -23.55,
        longitude: -46.63,
        accuracyM: 5,
        isMockLocation: false,
      }),
    ).toEqual({ ok: true, distanceM: 0 });
  });
  it('a imprecisão do GPS conta a favor, até 50 m', () => {
    expect(at(10)).toEqual({ ok: false, code: 'outside_radius' });
    expect(at(20)).toMatchObject({ ok: true, distanceM: 167 });
    expect(at(100)).toMatchObject({ ok: true });
  });
  it('GPS impreciso demais', () => {
    expect(at(101)).toEqual({ ok: false, code: 'gps_inaccurate' });
  });
  it('localização simulada', () => {
    expect(at(5, true)).toEqual({ ok: false, code: 'mock_location' });
  });
  it('longe da academia', () => {
    expect(
      checkGeofence({
        gym,
        latitude: -23.56,
        longitude: -46.63,
        accuracyM: 5,
        isMockLocation: false,
      }),
    ).toEqual({ ok: false, code: 'outside_radius' });
  });
});

const bronze = { id: 'b', name: 'Bronze', rank: 1 };
const prata = { id: 'p', name: 'Prata', rank: 2 };
const ouro = { id: 'o', name: 'Ouro', rank: 3 };
const now = new Date('2026-12-03T12:00:00Z');
const later = new Date('2026-12-20T00:00:00Z');
const before = new Date('2026-12-01T00:00:00Z');

const sub = (over: Partial<SubscriptionEntitlement> = {}): SubscriptionEntitlement => ({
  id: 'sub',
  status: 'active',
  currentPeriodEnd: later,
  category: prata,
  usedToday: false,
  ...over,
});
const credit = (over: Partial<CreditEntitlement> = {}): CreditEntitlement => ({
  id: 'cr',
  category: ouro,
  remaining: 2,
  expiresAt: later,
  ...over,
});
const choose = (
  gymCategory: typeof bronze,
  s: SubscriptionEntitlement | null,
  credits: CreditEntitlement[] = [],
) => chooseEntitlement({ gymCategory, subscription: s, credits, now });

describe('qual direito usar', () => {
  it('plano cobre a categoria igual ou menor', () => {
    expect(choose(prata, sub())).toMatchObject({ ok: true, source: 'subscription' });
    expect(choose(bronze, sub())).toMatchObject({ ok: true, source: 'subscription' });
  });
  it('plano não cobre categoria maior', () => {
    expect(choose(ouro, sub())).toEqual({ ok: false, code: 'category_not_included' });
  });
  it('plano já usado hoje', () => {
    expect(choose(prata, sub({ usedToday: true }))).toEqual({
      ok: false,
      code: 'daily_limit_reached',
    });
  });
  it('plano usado ou sem cobertura cai no crédito avulso', () => {
    expect(choose(prata, sub({ usedToday: true }), [credit()])).toMatchObject({
      ok: true,
      source: 'credit',
      creditId: 'cr',
    });
    expect(choose(ouro, sub(), [credit()])).toMatchObject({ ok: true, source: 'credit' });
  });
  it('pagamento pendente', () => {
    expect(choose(bronze, sub({ status: 'past_due' }))).toEqual({
      ok: false,
      code: 'subscription_past_due',
    });
  });
  it('assinatura pendente ou com período vencido não vale', () => {
    expect(choose(bronze, sub({ status: 'pending' }))).toEqual({
      ok: false,
      code: 'no_entitlement',
    });
    expect(choose(bronze, sub({ currentPeriodEnd: before }))).toEqual({
      ok: false,
      code: 'no_entitlement',
    });
  });
  it('sem nada', () => {
    expect(choose(bronze, null)).toEqual({ ok: false, code: 'no_entitlement' });
  });
  it('crédito: ignora vencido, esgotado e de categoria menor', () => {
    const credits = [
      credit({ id: 'vencido', expiresAt: before }),
      credit({ id: 'esgotado', remaining: 0 }),
      credit({ id: 'bronze', category: bronze }),
    ];
    expect(choose(prata, null, credits)).toEqual({ ok: false, code: 'no_entitlement' });
  });
  it('crédito: usa a menor categoria que serve e, nela, o que vence antes', () => {
    const credits = [
      credit({ id: 'ouro' }),
      credit({ id: 'prata-tarde', category: prata, expiresAt: later }),
      credit({ id: 'prata-cedo', category: prata, expiresAt: new Date('2026-12-10T00:00:00Z') }),
    ];
    expect(choose(bronze, null, credits)).toMatchObject({ creditId: 'prata-cedo' });
  });
});

describe('código de erro do Postgres', () => {
  it('lê o código no erro ou na causa', () => {
    expect(pgErrorCode({ code: '23505' })).toBe('23505');
    expect(pgErrorCode(new Error('x', { cause: { code: '23514' } }))).toBe('23514');
    expect(pgErrorCode(new Error('x'))).toBeUndefined();
    expect(pgErrorCode('x')).toBeUndefined();
  });
});
