import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { CentsSchema, DateTimeSchema, IdSchema } from './common';
import { GymStatusSchema } from './gyms';

export const AdminGymListItemSchema = z.object({
  id: IdSchema,
  name: z.string(),
  city: z.string(),
  state: z.string(),
  status: GymStatusSchema,
  category: CategoryRefSchema,
  createdAt: DateTimeSchema,
});
export type AdminGymListItem = z.infer<typeof AdminGymListItemSchema>;

// Decisão sobre uma academia: aprovar exige a categoria final; recusar e suspender exigem motivo.
export const GymReviewDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('approve'), categoryId: IdSchema }),
  z.object({ decision: z.literal('reject'), reason: z.string().trim().min(3).max(300) }),
  z.object({ decision: z.literal('suspend'), reason: z.string().trim().min(3).max(300) }),
]);
export type GymReviewDecision = z.infer<typeof GymReviewDecisionSchema>;

// Diagnóstico de integração externa (admin): as credenciais existem e autenticam?
export const IntegrationStatusSchema = z.object({
  provider: z.literal('appmax'),
  environment: z.enum(['sandbox', 'production']),
  configured: z.boolean(),
  authenticated: z.boolean(),
  error: z.string().nullable(),
});
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

// Valor de repasse por check-in confirmado, por categoria da academia, com vigência.
// Lançamentos já feitos não mudam; a regra nova vale para check-ins a partir da data.
export const PayoutRuleSchema = z.object({
  id: IdSchema,
  category: CategoryRefSchema,
  amountPerCheckinCents: CentsSchema,
  effectiveFrom: z.iso.date(),
  createdAt: DateTimeSchema,
});
export type PayoutRule = z.infer<typeof PayoutRuleSchema>;

export const PayoutRulesResponseSchema = z.object({ items: z.array(PayoutRuleSchema) });
export type PayoutRulesResponse = z.infer<typeof PayoutRulesResponseSchema>;

export const CreatePayoutRuleRequestSchema = z.object({
  categoryId: IdSchema,
  amountPerCheckinCents: z.number().int().min(0).max(100_000),
  effectiveFrom: z.iso.date(),
});
export type CreatePayoutRuleRequest = z.infer<typeof CreatePayoutRuleRequestSchema>;
