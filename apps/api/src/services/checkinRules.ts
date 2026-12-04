import type {
  CategoryRef,
  CheckinRefusalCode,
  SubscriptionStatus,
} from '@assinatura-academia/contracts';
import {
  GPS_TOLERANCE_MAX_M,
  MAX_GPS_ACCURACY_M,
  canAccessCategory,
} from '@assinatura-academia/contracts';
import { distanceM } from './geo';

// Regras puras do check-in (sem banco e sem HTTP), testadas isoladamente.

export const REFUSAL_MESSAGES: Record<CheckinRefusalCode, string> = {
  gym_unavailable: 'Esta academia não está disponível para check-in.',
  no_entitlement: 'Você não tem plano ativo nem check-ins avulsos para usar.',
  category_not_included: 'Seu plano não inclui academias desta categoria.',
  subscription_past_due: 'Sua assinatura está com pagamento pendente.',
  gps_inaccurate: 'A localização do aparelho está imprecisa. Tente ao ar livre ou perto da porta.',
  mock_location: 'Desative a localização simulada para fazer check-in.',
  outside_radius: 'Você precisa estar na academia para fazer check-in.',
  slot_full: 'A academia está lotada neste horário.',
  daily_limit_reached: 'Você já fez o check-in de hoje pelo plano.',
};

export type GeofenceInput = {
  gym: { latitude: number; longitude: number; checkinRadiusM: number };
  latitude: number;
  longitude: number;
  accuracyM: number;
  isMockLocation: boolean;
};

// Distância medida no servidor. A imprecisão do GPS conta a favor do atleta só até
// GPS_TOLERANCE_MAX_M, e leituras piores que MAX_GPS_ACCURACY_M são recusadas.
export const checkGeofence = (
  input: GeofenceInput,
): { ok: true; distanceM: number } | { ok: false; code: CheckinRefusalCode } => {
  if (input.isMockLocation) return { ok: false, code: 'mock_location' };
  if (input.accuracyM > MAX_GPS_ACCURACY_M) return { ok: false, code: 'gps_inaccurate' };
  const d = Math.round(
    distanceM(
      { lat: input.latitude, lng: input.longitude },
      { lat: input.gym.latitude, lng: input.gym.longitude },
    ),
  );
  const allowed = input.gym.checkinRadiusM + Math.min(input.accuracyM, GPS_TOLERANCE_MAX_M);
  return d <= allowed ? { ok: true, distanceM: d } : { ok: false, code: 'outside_radius' };
};

export type SubscriptionEntitlement = {
  id: string;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  category: CategoryRef;
  usedToday: boolean;
};

export type CreditEntitlement = {
  id: string;
  category: CategoryRef;
  remaining: number;
  expiresAt: Date;
};

export type EntitlementChoice =
  | { ok: true; source: 'subscription'; subscriptionId: string; category: CategoryRef }
  | { ok: true; source: 'credit'; creditId: string; category: CategoryRef }
  | { ok: false; code: CheckinRefusalCode };

// Escolhe com o que pagar o check-in. Ordem: o plano (se cobre a categoria e o check-in do dia
// está livre); senão um crédito avulso válido para a categoria, o de menor categoria que serve
// e, entre esses, o que vence primeiro. Sem nenhum, a recusa explica o motivo mais útil.
export const chooseEntitlement = (input: {
  gymCategory: CategoryRef;
  subscription: SubscriptionEntitlement | null;
  credits: readonly CreditEntitlement[];
  now: Date;
}): EntitlementChoice => {
  const { gymCategory, subscription: sub, now } = input;
  const subInPeriod = sub !== null && (sub.currentPeriodEnd === null || sub.currentPeriodEnd > now);
  const subCovers =
    sub !== null && subInPeriod && canAccessCategory(sub.category.rank, gymCategory.rank);

  if (sub && sub.status === 'active' && subCovers && !sub.usedToday) {
    return { ok: true, source: 'subscription', subscriptionId: sub.id, category: sub.category };
  }

  const credit = input.credits
    .filter(
      (c) =>
        c.remaining > 0 &&
        c.expiresAt > now &&
        canAccessCategory(c.category.rank, gymCategory.rank),
    )
    .sort(
      (a, b) => a.category.rank - b.category.rank || a.expiresAt.getTime() - b.expiresAt.getTime(),
    )[0];
  if (credit) return { ok: true, source: 'credit', creditId: credit.id, category: credit.category };

  if (sub && sub.status === 'past_due') return { ok: false, code: 'subscription_past_due' };
  if (sub && sub.status === 'active' && subInPeriod) {
    return { ok: false, code: subCovers ? 'daily_limit_reached' : 'category_not_included' };
  }
  return { ok: false, code: 'no_entitlement' };
};
