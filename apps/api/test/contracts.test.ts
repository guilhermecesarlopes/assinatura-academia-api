import {
  GymSummarySchema,
  AdminDashboardSchema,
  BillingIntervalSchema,
  CapacityDayRequestSchema,
  CheckinSourceSchema,
  CheckinStatusSchema,
  ConfirmationMethodSchema,
  CreateCheckinRequestSchema,
  GymMemberRoleSchema,
  GymRegistrationRequestSchema,
  GymReviewDecisionSchema,
  GymSearchQuerySchema,
  GymStatusSchema,
  ModalitiesResponseSchema,
  SubscriptionStatusSchema,
  UserRoleSchema,
  UserStatusSchema,
  EmailKindSchema,
  EmailStatusSchema,
  WorkoutSourceSchema,
  canAccessCategory,
  occupancyLevel,
} from '@assinatura-academia/contracts';
import { schema } from '@assinatura-academia/db';
import { describe, expect, it } from 'vitest';

const uuid = '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f';

describe('contratos e banco usam os mesmos valores', () => {
  it.each([
    ['user_role', UserRoleSchema.options, schema.userRole.enumValues],
    ['user_status', UserStatusSchema.options, schema.userStatus.enumValues],
    ['email_kind', EmailKindSchema.options, schema.emailKind.enumValues],
    ['email_status', EmailStatusSchema.options, schema.emailStatus.enumValues],
    ['gym_status', GymStatusSchema.options, schema.gymStatus.enumValues],
    ['gym_member_role', GymMemberRoleSchema.options, schema.gymMemberRole.enumValues],
    ['billing_interval', BillingIntervalSchema.options, schema.billingInterval.enumValues],
    ['subscription_status', SubscriptionStatusSchema.options, schema.subscriptionStatus.enumValues],
    ['checkin_status', CheckinStatusSchema.options, schema.checkinStatus.enumValues],
    ['checkin_source', CheckinSourceSchema.options, schema.checkinSource.enumValues],
    ['confirmation_method', ConfirmationMethodSchema.options, schema.confirmationMethod.enumValues],
    ['workout_source', WorkoutSourceSchema.options, schema.workoutSource.enumValues],
  ])('%s', (_name, contract, db) => {
    expect([...contract].sort()).toEqual([...db].sort());
  });
});

describe('regras de negócio compartilhadas', () => {
  it('plano de categoria maior ou igual acessa a academia', () => {
    expect(canAccessCategory(2, 1)).toBe(true);
    expect(canAccessCategory(2, 2)).toBe(true);
    expect(canAccessCategory(2, 3)).toBe(false);
  });

  it('nível de lotação', () => {
    expect(occupancyLevel(0, 30)).toBe('free');
    expect(occupancyLevel(25, 30)).toBe('filling');
    expect(occupancyLevel(30, 30)).toBe('full');
    expect(occupancyLevel(0, 0)).toBe('closed');
  });
});

describe('validações de entrada', () => {
  it('check-in exige coordenadas válidas', () => {
    const ok = CreateCheckinRequestSchema.safeParse({
      gymId: uuid,
      latitude: -23.55,
      longitude: -46.63,
      accuracyM: 12,
    });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.isMockLocation).toBe(false);
    expect(
      CreateCheckinRequestSchema.safeParse({
        gymId: uuid,
        latitude: 91,
        longitude: 0,
        accuracyM: 5,
      }).success,
    ).toBe(false);
  });

  it('busca de academias converte a query string', () => {
    const r = GymSearchQuerySchema.safeParse({ lat: '-23.55', lng: '-46.63' });
    expect(r.success && r.data.radiusKm).toBe(5);
    expect(r.success && r.data.limit).toBe(20);
    expect(GymSearchQuerySchema.safeParse({ lat: 'x', lng: '0' }).success).toBe(false);
  });

  it('capacidade recusa faixas sobrepostas ou invertidas', () => {
    const base = { startTime: '06:00', endTime: '12:00', capacity: 20 };
    expect(
      CapacityDayRequestSchema.safeParse({
        weekday: 1,
        rules: [base, { startTime: '12:00', endTime: '22:00', capacity: 30 }],
      }).success,
    ).toBe(true);
    expect(
      CapacityDayRequestSchema.safeParse({
        weekday: 1,
        rules: [base, { startTime: '11:00', endTime: '14:00', capacity: 30 }],
      }).success,
    ).toBe(false);
    expect(
      CapacityDayRequestSchema.safeParse({
        weekday: 1,
        rules: [{ startTime: '10:00', endTime: '09:00', capacity: 5 }],
      }).success,
    ).toBe(false);
  });

  it('cadastro de academia valida CNPJ, UF e CEP', () => {
    const valid = {
      name: 'Iron Gym',
      legalName: 'Iron Gym Ltda',
      cnpj: '12345678000190',
      phone: '+5511999998888',
      addressLine: 'Rua A, 100',
      city: 'São Paulo',
      state: 'SP',
      postalCode: '01000000',
      latitude: -23.55,
      longitude: -46.63,
      requestedCategoryId: uuid,
      modalityIds: [uuid],
      defaultHourlyCapacity: 20,
      bankAccount: {
        holderName: 'Iron Gym Ltda',
        holderDocument: '12345678000190',
        bankCode: '341',
        branch: '1234',
        account: '12345',
        accountDigit: '6',
        type: 'checking',
      },
    };
    const r = GymRegistrationRequestSchema.safeParse(valid);
    expect(r.success && r.data.checkinRadiusM).toBe(150);
    expect(
      GymRegistrationRequestSchema.safeParse({ ...valid, cnpj: '12.345.678/0001-90' }).success,
    ).toBe(false);
    expect(GymRegistrationRequestSchema.safeParse({ ...valid, state: 'sp' }).success).toBe(false);
  });

  it('decisão do admin exige categoria ao aprovar e motivo ao recusar', () => {
    expect(
      GymReviewDecisionSchema.safeParse({ decision: 'approve', categoryId: uuid }).success,
    ).toBe(true);
    expect(GymReviewDecisionSchema.safeParse({ decision: 'approve' }).success).toBe(false);
    expect(GymReviewDecisionSchema.safeParse({ decision: 'reject', reason: '' }).success).toBe(
      false,
    );
  });

  it('catálogo de modalidades: id e nome', () => {
    expect(
      ModalitiesResponseSchema.safeParse({ items: [{ id: uuid, name: 'Musculação' }] }).success,
    ).toBe(true);
    expect(ModalitiesResponseSchema.safeParse({ items: [{ id: uuid, name: '' }] }).success).toBe(
      false,
    );
  });

  it('painel do admin: só contagens e valores não negativos', () => {
    const zero = {
      generatedAt: '2026-12-04T12:00:00.000Z',
      subscribers: { active: 0, pastDue: 0, byCategory: [] },
      athletes: { total: 0, newLast30Days: 0 },
      checkins: { confirmedToday: 0, confirmedLast30Days: 0, pendingNow: 0 },
      revenue: { monthToDateCents: 0, last30DaysCents: 0 },
      payouts: { accruedCents: 0, toPayCents: 0, toPayCount: 0 },
      gyms: { approved: 0, pending: 0 },
    };
    expect(AdminDashboardSchema.safeParse(zero).success).toBe(true);
    expect(
      AdminDashboardSchema.safeParse({ ...zero, gyms: { approved: -1, pending: 0 } }).success,
    ).toBe(false);
  });
});

describe('foto da fachada no contrato', () => {
  const summary = {
    id: '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e0f',
    name: 'Academia',
    slug: 'academia',
    category: { id: '0190a5f8-1c2b-7c3d-8e4f-5a6b7c8d9e10', name: 'Prata', rank: 2 },
    latitude: -20.2,
    longitude: -50.9,
    distanceM: 100,
    modalities: [],
    occupancyNow: null,
  };
  it('a busca sempre informa a fachada (ou null)', () => {
    expect(GymSummarySchema.safeParse(summary).success).toBe(false);
    expect(GymSummarySchema.safeParse({ ...summary, facadePhoto: null }).success).toBe(true);
    const photo = { id: summary.id, path: `/gym-photos/${summary.id}`, isFacade: true };
    expect(GymSummarySchema.safeParse({ ...summary, facadePhoto: photo }).success).toBe(true);
  });
});
