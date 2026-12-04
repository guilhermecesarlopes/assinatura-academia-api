import { z } from 'zod';

// E-mails transacionais (fila email_outbox da API). Os tipos ficam aqui para o banco e,
// no futuro, uma tela do admin usarem os mesmos valores.
export const EmailKindSchema = z.enum([
  'welcome',
  'gym_registered',
  'gym_approved',
  'gym_rejected',
  'payment_confirmed',
  'payment_failed',
  'subscription_past_due',
]);
export type EmailKind = z.infer<typeof EmailKindSchema>;

export const EmailStatusSchema = z.enum(['pending', 'sent', 'failed', 'skipped']);
export type EmailStatus = z.infer<typeof EmailStatusSchema>;
