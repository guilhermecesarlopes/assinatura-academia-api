import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { CentsSchema, DateTimeSchema, IdSchema } from './common';
import { BillingCustomerSchema, PaymentSchema } from './payments';

export const BillingIntervalSchema = z.enum(['monthly', 'quarterly', 'yearly']);
export type BillingInterval = z.infer<typeof BillingIntervalSchema>;

export const PlanSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  category: CategoryRefSchema,
  priceCents: CentsSchema,
  interval: BillingIntervalSchema,
});
export type Plan = z.infer<typeof PlanSchema>;

export const PlansResponseSchema = z.object({ items: z.array(PlanSchema) });
export type PlansResponse = z.infer<typeof PlansResponseSchema>;

export const SubscriptionStatusSchema = z.enum([
  'pending',
  'active',
  'past_due',
  'canceled',
  'expired',
]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

export const SubscriptionSchema = z.object({
  id: IdSchema,
  status: SubscriptionStatusSchema,
  plan: PlanSchema,
  currentPeriodEnd: DateTimeSchema.nullable(),
  canceledAt: DateTimeSchema.nullable(),
});
export type Subscription = z.infer<typeof SubscriptionSchema>;

// MVP: só cartão (assinatura recorrente da Appmax). O número do cartão nunca passa pela API: o
// app manda o token gerado pelo appmax.js (ADR 0005).
export const CreateSubscriptionRequestSchema = z.object({
  planId: IdSchema,
  paymentMethod: z.literal('credit_card'),
  cardToken: z.string().min(1).max(200),
  holderName: z.string().trim().min(3).max(100),
  customer: BillingCustomerSchema,
});
export type CreateSubscriptionRequest = z.infer<typeof CreateSubscriptionRequestSchema>;

export const CreateSubscriptionResponseSchema = z.object({
  subscription: SubscriptionSchema,
  payment: PaymentSchema,
});
export type CreateSubscriptionResponse = z.infer<typeof CreateSubscriptionResponseSchema>;
