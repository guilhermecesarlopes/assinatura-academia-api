import { z } from 'zod';
import { CentsSchema, CursorQuerySchema, DateTimeSchema, IdSchema, pageOf } from './common';

// Repasse às academias (ADR 0005): cada check-in confirmado lança um valor; o fechamento agrupa
// os lançamentos de cada academia até uma data num repasse, que o admin paga e marca como pago.

export const PayoutStatusSchema = z.enum(['open', 'processing', 'paid', 'failed']);
export type PayoutStatus = z.infer<typeof PayoutStatusSchema>;

export const PayoutSchema = z.object({
  id: IdSchema,
  gym: z.object({ id: IdSchema, name: z.string() }),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  totalCents: CentsSchema,
  checkinCount: z.number().int().nonnegative(),
  status: PayoutStatusSchema,
  reference: z.string().nullable(),
  failureReason: z.string().nullable(),
  paidAt: DateTimeSchema.nullable(),
  createdAt: DateTimeSchema,
});
export type Payout = z.infer<typeof PayoutSchema>;

export const PayoutsQuerySchema = CursorQuerySchema.extend({
  status: PayoutStatusSchema.optional(),
  gymId: IdSchema.optional(),
});
export type PayoutsQuery = z.infer<typeof PayoutsQuerySchema>;

export const PayoutsResponseSchema = pageOf(PayoutSchema);
export type PayoutsResponse = z.infer<typeof PayoutsResponseSchema>;

// Detalhe para o admin pagar: a conta aparece completa só aqui.
export const AdminPayoutDetailSchema = PayoutSchema.extend({
  account: z
    .object({
      holderName: z.string(),
      holderDocument: z.string(),
      bankCode: z.string(),
      branch: z.string(),
      account: z.string(),
      accountDigit: z.string(),
      type: z.enum(['checking', 'savings']),
    })
    .nullable(),
});
export type AdminPayoutDetail = z.infer<typeof AdminPayoutDetailSchema>;

// Fecha os lançamentos com data de check-in até periodEnd (inclusive). periodEnd < hoje.
export const ClosePayoutsRequestSchema = z.object({ periodEnd: z.iso.date() });
export type ClosePayoutsRequest = z.infer<typeof ClosePayoutsRequestSchema>;

export const ClosePayoutsResponseSchema = z.object({ items: z.array(PayoutSchema) });
export type ClosePayoutsResponse = z.infer<typeof ClosePayoutsResponseSchema>;

export const MarkPayoutPaidRequestSchema = z.object({
  reference: z.string().trim().min(3).max(120),
});
export type MarkPayoutPaidRequest = z.infer<typeof MarkPayoutPaidRequestSchema>;

export const MarkPayoutFailedRequestSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});
export type MarkPayoutFailedRequest = z.infer<typeof MarkPayoutFailedRequestSchema>;

// Extrato da academia: saldo ainda não fechado + repasses.
export const GymPayoutsResponseSchema = PayoutsResponseSchema.extend({
  pending: z.object({ totalCents: CentsSchema, checkinCount: z.number().int().nonnegative() }),
});
export type GymPayoutsResponse = z.infer<typeof GymPayoutsResponseSchema>;
