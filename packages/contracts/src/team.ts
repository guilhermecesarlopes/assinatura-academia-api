import { z } from 'zod';
import { DateTimeSchema, IdSchema } from './common';
import { GymMemberRoleSchema } from './users';

// Equipe da academia. A pessoa cria a própria conta no app; o dono (ou gestor) a adiciona pelo
// e-mail. Papéis: dono adiciona gestor e recepcionista; gestor adiciona recepcionista.

export const GymStaffRoleSchema = z.enum(['manager', 'receptionist']);
export type GymStaffRole = z.infer<typeof GymStaffRoleSchema>;

export const GymMemberSchema = z.object({
  userId: IdSchema,
  name: z.string(),
  email: z.string(),
  role: GymMemberRoleSchema,
  since: DateTimeSchema,
});
export type GymMember = z.infer<typeof GymMemberSchema>;

export const GymMembersResponseSchema = z.object({ items: z.array(GymMemberSchema) });
export type GymMembersResponse = z.infer<typeof GymMembersResponseSchema>;

export const AddGymMemberRequestSchema = z.object({
  email: z.email().trim().toLowerCase(),
  role: GymStaffRoleSchema,
});
export type AddGymMemberRequest = z.infer<typeof AddGymMemberRequestSchema>;

export const ChangeGymMemberRoleRequestSchema = z.object({ role: GymStaffRoleSchema });
export type ChangeGymMemberRoleRequest = z.infer<typeof ChangeGymMemberRoleRequestSchema>;
