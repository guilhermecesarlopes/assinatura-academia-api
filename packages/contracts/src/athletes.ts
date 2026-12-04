import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { CheckinSourceSchema, CheckinStatusSchema } from './checkins';
import { CentsSchema, CursorQuerySchema, DateTimeSchema, IdSchema, pageOf } from './common';
import { PaymentKindSchema, PaymentStatusSchema } from './payments';
import { SubscriptionStatusSchema } from './plans';
import { UserStatusSchema } from './users';

// Gestão de atletas pelo admin (suporte). Só o necessário para atender: nome, e-mail,
// assinatura, créditos, check-ins e pagamentos. Nada de saúde, documento ou nascimento (LGPD).

export const AdminAthletesQuerySchema = CursorQuerySchema.extend({
  // Busca por nome ou e-mail (parte do texto).
  q: z.string().trim().min(2).max(100).optional(),
  status: UserStatusSchema.exclude(['deleted']).optional(),
});
export type AdminAthletesQuery = z.infer<typeof AdminAthletesQuerySchema>;

const AthleteSubscriptionSchema = z.object({
  id: IdSchema,
  status: SubscriptionStatusSchema,
  planName: z.string(),
  category: CategoryRefSchema,
  currentPeriodEnd: DateTimeSchema.nullable(),
  canceledAt: DateTimeSchema.nullable(),
});

export const AdminAthleteListItemSchema = z.object({
  id: IdSchema,
  name: z.string(),
  email: z.string(),
  status: UserStatusSchema,
  createdAt: DateTimeSchema,
  subscription: AthleteSubscriptionSchema.pick({ status: true, planName: true }).nullable(),
});
export type AdminAthleteListItem = z.infer<typeof AdminAthleteListItemSchema>;

export const AdminAthletesResponseSchema = pageOf(AdminAthleteListItemSchema);
export type AdminAthletesResponse = z.infer<typeof AdminAthletesResponseSchema>;

export const AdminAthleteDetailSchema = AdminAthleteListItemSchema.omit({
  subscription: true,
}).extend({
  // Assinatura mais recente (viva ou não).
  subscription: AthleteSubscriptionSchema.nullable(),
  credits: z.array(
    z.object({
      id: IdSchema,
      category: CategoryRefSchema,
      remaining: z.number().int().nonnegative(),
      total: z.number().int().positive(),
      expiresAt: DateTimeSchema,
    }),
  ),
  recentCheckins: z.array(
    z.object({
      id: IdSchema,
      gym: z.object({ id: IdSchema, name: z.string() }),
      status: CheckinStatusSchema,
      source: CheckinSourceSchema,
      createdAt: DateTimeSchema,
    }),
  ),
  recentPayments: z.array(
    z.object({
      id: IdSchema,
      kind: PaymentKindSchema,
      method: z.string(),
      status: PaymentStatusSchema,
      amountCents: CentsSchema,
      paidAt: DateTimeSchema.nullable(),
      createdAt: DateTimeSchema,
    }),
  ),
});
export type AdminAthleteDetail = z.infer<typeof AdminAthleteDetailSchema>;

// Bloqueio: a conta perde o acesso na hora (sessões encerradas). Motivo vai para a auditoria.
export const BlockAthleteRequestSchema = z.object({ reason: z.string().trim().min(3).max(300) });
export type BlockAthleteRequest = z.infer<typeof BlockAthleteRequestSchema>;
