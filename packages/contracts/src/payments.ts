import { z } from 'zod';
import { CentsSchema, DateTimeSchema, IdSchema } from './common';

// Pagamentos pela Appmax (ADR 0005). Valores em centavos.

export const PaymentMethodSchema = z.enum(['pix', 'credit_card']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const PaymentStatusSchema = z.enum(['pending', 'paid', 'failed', 'refunded', 'canceled']);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const PaymentKindSchema = z.enum(['subscription_charge', 'checkin_pack']);
export type PaymentKind = z.infer<typeof PaymentKindSchema>;

// Dados de cobrança exigidos pela Appmax. O IP vem do callback onIp do appmax.js no front.
export const BillingCustomerSchema = z.object({
  document: z.string().regex(/^\d{11}$/, 'CPF só com dígitos'),
  phone: z.string().regex(/^\d{10,11}$/, 'Telefone com DDD, só dígitos'),
  ip: z.union([z.ipv4(), z.ipv6()]),
});
export type BillingCustomer = z.infer<typeof BillingCustomerSchema>;

// Cartão: só o token do appmax.js (onTokenize). O número nunca passa pela API.
export const CardPaymentSchema = z.object({
  token: z.string().min(8).max(200),
  holderName: z.string().trim().min(3).max(100),
});
export type CardPayment = z.infer<typeof CardPaymentSchema>;

export const PixChargeSchema = z.object({
  // PNG em base64 só na criação; depois o app gera o QR a partir do copia e cola.
  qrCodePngBase64: z.string().nullable(),
  copyPaste: z.string(),
  expiresAt: z.string().nullable(),
});
export type PixCharge = z.infer<typeof PixChargeSchema>;

export const PaymentSchema = z.object({
  id: IdSchema,
  kind: PaymentKindSchema,
  method: PaymentMethodSchema,
  status: PaymentStatusSchema,
  amountCents: CentsSchema,
  createdAt: DateTimeSchema,
  paidAt: DateTimeSchema.nullable(),
  failureReason: z.string().nullable(),
  // Só no pagamento Pix pendente, para mostrar o QR code de novo.
  pix: PixChargeSchema.nullable(),
});
export type Payment = z.infer<typeof PaymentSchema>;

// Configuração pública do checkout com cartão (web e app). O externalId da Appmax é um
// identificador, não um segredo; sem ele o cartão fica indisponível (enabled: false).
export const PaymentsConfigSchema = z.object({
  card: z.discriminatedUnion('enabled', [
    z.object({ enabled: z.literal(false) }),
    z.object({ enabled: z.literal(true), scriptUrl: z.url(), externalId: z.string().min(1) }),
  ]),
});
export type PaymentsConfig = z.infer<typeof PaymentsConfigSchema>;

// Cobranças do atleta (mais recentes primeiro), para a tela da assinatura no app.
export const PaymentsResponseSchema = z.object({ items: z.array(PaymentSchema) });
export type PaymentsResponse = z.infer<typeof PaymentsResponseSchema>;

export const CHECKIN_PACK_SIZES = [1, 5, 10] as const;
export const CHECKIN_PACK_VALIDITY_DAYS = 90;

// Pacote de check-ins avulsos: vale em academias até a categoria escolhida.
export const CreateCheckinPackRequestSchema = z
  .object({
    categoryId: IdSchema,
    quantity: z.union(CHECKIN_PACK_SIZES.map((n) => z.literal(n))),
    method: PaymentMethodSchema,
    customer: BillingCustomerSchema,
    card: CardPaymentSchema.optional(),
  })
  .refine((r) => r.method !== 'credit_card' || r.card !== undefined, {
    message: 'Informe o cartão',
    path: ['card'],
  });
export type CreateCheckinPackRequest = z.infer<typeof CreateCheckinPackRequestSchema>;

export const CheckinCreditSchema = z.object({
  id: IdSchema,
  category: z.object({ id: IdSchema, name: z.string(), rank: z.number().int() }),
  quantityTotal: z.number().int(),
  quantityUsed: z.number().int(),
  expiresAt: DateTimeSchema,
});
export type CheckinCredit = z.infer<typeof CheckinCreditSchema>;

export const CheckinCreditsResponseSchema = z.object({ items: z.array(CheckinCreditSchema) });
export type CheckinCreditsResponse = z.infer<typeof CheckinCreditsResponseSchema>;
