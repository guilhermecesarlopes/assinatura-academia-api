import { z } from 'zod';
import { IdSchema } from './common';
import { SubscriptionSchema } from './plans';

export const UserRoleSchema = z.enum(['athlete', 'gym_staff', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

// Conta: bloqueada não usa nada (a API responde 403); excluída foi anonimizada (LGPD).
export const UserStatusSchema = z.enum(['active', 'blocked', 'deleted']);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const GymMemberRoleSchema = z.enum(['owner', 'manager', 'receptionist']);
export type GymMemberRole = z.infer<typeof GymMemberRoleSchema>;

export const MeResponseSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  email: z.email(),
  role: UserRoleSchema,
  hasHealthConsent: z.boolean(),
  subscription: SubscriptionSchema.nullable(),
  gyms: z.array(z.object({ id: IdSchema, name: z.string(), role: GymMemberRoleSchema })),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;
