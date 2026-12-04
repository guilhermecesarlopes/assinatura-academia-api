import { z } from 'zod';
import { IdSchema } from './common';
import { SubscriptionSchema } from './plans';

export const UserRoleSchema = z.enum(['athlete', 'gym_staff', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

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
