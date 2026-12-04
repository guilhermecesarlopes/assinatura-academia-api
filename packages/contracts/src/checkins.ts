import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { DateTimeSchema, IdSchema, LatitudeSchema, LongitudeSchema } from './common';
import { SlotOccupancySchema } from './gyms';

// Regras de negócio compartilhadas por API, web e app.
export const CHECKIN_WINDOW_MINUTES = 10;
export const MAX_GPS_ACCURACY_M = 100;
export const GPS_TOLERANCE_MAX_M = 50;

export const CheckinStatusSchema = z.enum([
  'pending',
  'confirmed',
  'rejected',
  'expired',
  'canceled',
]);
export type CheckinStatus = z.infer<typeof CheckinStatusSchema>;

export const CheckinSourceSchema = z.enum(['subscription', 'credit']);
export type CheckinSource = z.infer<typeof CheckinSourceSchema>;

export const ConfirmationMethodSchema = z.enum(['manual', 'auto']);
export type ConfirmationMethod = z.infer<typeof ConfirmationMethodSchema>;

// Códigos de recusa: o app mostra uma mensagem e um próximo passo para cada um.
export const CheckinRefusalCodeSchema = z.enum([
  'gym_unavailable',
  'no_entitlement',
  'category_not_included',
  'subscription_past_due',
  'gps_inaccurate',
  'mock_location',
  'outside_radius',
  'slot_full',
  'daily_limit_reached',
]);
export type CheckinRefusalCode = z.infer<typeof CheckinRefusalCodeSchema>;

export const CreateCheckinRequestSchema = z.object({
  gymId: IdSchema,
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  accuracyM: z.number().int().min(0).max(5000),
  isMockLocation: z.boolean().default(false),
});
export type CreateCheckinRequest = z.infer<typeof CreateCheckinRequestSchema>;

export const CheckinSchema = z.object({
  id: IdSchema,
  status: CheckinStatusSchema,
  source: CheckinSourceSchema,
  gym: z.object({ id: IdSchema, name: z.string() }),
  createdAt: DateTimeSchema,
  expiresAt: DateTimeSchema,
  confirmedAt: DateTimeSchema.nullable(),
  rejectionReason: z.string().nullable(),
});
export type Checkin = z.infer<typeof CheckinSchema>;

// Check-in mais recente do atleta nas últimas 24 h (aba Check-in do app). null se não houver.
export const CurrentCheckinResponseSchema = z.object({ checkin: CheckinSchema.nullable() });
export type CurrentCheckinResponse = z.infer<typeof CurrentCheckinResponseSchema>;

// Item da fila da recepção: o suficiente para conferir o atleta, nada além (LGPD).
export const ReceptionCheckinSchema = z.object({
  id: IdSchema,
  athlete: z.object({ id: IdSchema, name: z.string(), photoUrl: z.url().nullable() }),
  category: CategoryRefSchema,
  distanceM: z.number().int().nonnegative(),
  createdAt: DateTimeSchema,
  expiresAt: DateTimeSchema,
});
export type ReceptionCheckin = z.infer<typeof ReceptionCheckinSchema>;

export const ReceptionQueueResponseSchema = z.object({
  items: z.array(ReceptionCheckinSchema),
  occupancyNow: SlotOccupancySchema.nullable(),
});
export type ReceptionQueueResponse = z.infer<typeof ReceptionQueueResponseSchema>;

export const RejectCheckinRequestSchema = z.object({
  reason: z.string().trim().min(3).max(200),
});
export type RejectCheckinRequest = z.infer<typeof RejectCheckinRequestSchema>;
