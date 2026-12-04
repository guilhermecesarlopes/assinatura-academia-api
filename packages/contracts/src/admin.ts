import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { CentsSchema, CursorQuerySchema, DateTimeSchema, IdSchema, pageOf } from './common';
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

export const AdminGymsQuerySchema = CursorQuerySchema.extend({
  status: GymStatusSchema.optional(),
});
export type AdminGymsQuery = z.infer<typeof AdminGymsQuerySchema>;

export const AdminGymsResponseSchema = pageOf(AdminGymListItemSchema);
export type AdminGymsResponse = z.infer<typeof AdminGymsResponseSchema>;

// Ficha para a análise do cadastro. A conta de repasse aparece mascarada.
export const AdminGymDetailSchema = AdminGymListItemSchema.extend({
  legalName: z.string().nullable(),
  cnpj: z.string().nullable(),
  phone: z.string().nullable(),
  addressLine: z.string(),
  postalCode: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  defaultHourlyCapacity: z.number().int(),
  checkinRadiusM: z.number().int(),
  modalities: z.array(z.string()),
  approvedAt: DateTimeSchema.nullable(),
  payoutAccount: z
    .object({
      holderName: z.string(),
      bankCode: z.string(),
      branch: z.string(),
      accountMasked: z.string(),
      type: z.enum(['checking', 'savings']),
    })
    .nullable(),
});
export type AdminGymDetail = z.infer<typeof AdminGymDetailSchema>;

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

// Trilha de auditoria (admin). metadata nunca traz dado pessoal (só ids, status e valores).
export const AuditLogSchema = z.object({
  id: IdSchema,
  action: z.string(),
  entity: z.string(),
  entityId: IdSchema.nullable(),
  actor: z.object({ id: IdSchema, name: z.string() }).nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: DateTimeSchema,
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

export const AuditLogsQuerySchema = CursorQuerySchema.extend({
  entity: z
    .string()
    .regex(/^[a-z_]+$/)
    .max(40)
    .optional(),
  entityId: IdSchema.optional(),
  actorId: IdSchema.optional(),
  // Prefixo da ação, ex.: "payout." ou "gym.member_".
  action: z
    .string()
    .regex(/^[a-z_.]+$/)
    .max(60)
    .optional(),
});
export type AuditLogsQuery = z.infer<typeof AuditLogsQuerySchema>;

export const AuditLogsResponseSchema = pageOf(AuditLogSchema);
export type AuditLogsResponse = z.infer<typeof AuditLogsResponseSchema>;

// Relatórios financeiros em CSV (admin). Datas no horário de Brasília, intervalo de até 1 ano.
export const MAX_REPORT_DAYS = 366;
export const ReportQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((q) => q.from <= q.to, { message: 'from deve ser até to', path: ['from'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 < MAX_REPORT_DAYS, {
    message: `intervalo de no máximo ${MAX_REPORT_DAYS} dias`,
    path: ['to'],
  });
export type ReportQuery = z.infer<typeof ReportQuerySchema>;

// Painel do admin: números do momento. Datas no horário de Brasília. Só contagens e somas.
export const AdminDashboardSchema = z.object({
  generatedAt: DateTimeSchema,
  subscribers: z.object({
    active: z.number().int().nonnegative(),
    pastDue: z.number().int().nonnegative(),
    byCategory: z.array(
      z.object({ category: CategoryRefSchema, active: z.number().int().nonnegative() }),
    ),
  }),
  athletes: z.object({
    total: z.number().int().nonnegative(),
    newLast30Days: z.number().int().nonnegative(),
  }),
  checkins: z.object({
    confirmedToday: z.number().int().nonnegative(),
    confirmedLast30Days: z.number().int().nonnegative(),
    pendingNow: z.number().int().nonnegative(),
  }),
  revenue: z.object({ monthToDateCents: CentsSchema, last30DaysCents: CentsSchema }),
  payouts: z.object({
    // Lançado por check-in e ainda não fechado em repasse.
    accruedCents: CentsSchema,
    // Repasses fechados que faltam pagar (abertos, em processamento ou com falha).
    toPayCents: CentsSchema,
    toPayCount: z.number().int().nonnegative(),
  }),
  gyms: z.object({
    approved: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
  }),
});
export type AdminDashboard = z.infer<typeof AdminDashboardSchema>;
