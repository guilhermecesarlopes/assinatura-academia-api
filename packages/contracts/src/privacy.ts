import { z } from 'zod';
import { DateTimeSchema } from './common';

// LGPD: consentimentos e exclusão de conta.

export const ConsentKindSchema = z.enum(['terms', 'privacy', 'health_data', 'marketing']);
export type ConsentKind = z.infer<typeof ConsentKindSchema>;

// Versão vigente de cada documento. Mudou o texto, muda a versão: o app pede o aceite de novo.
export const CONSENT_VERSIONS: Record<ConsentKind, string> = {
  terms: '2026-12-04',
  privacy: '2026-12-04',
  health_data: '2026-12-04',
  marketing: '2026-12-04',
};

// Sem estes aceitos na versão vigente, o app bloqueia o uso até o atleta aceitar.
export const REQUIRED_CONSENTS: readonly ConsentKind[] = ['terms', 'privacy'];

export const ConsentStateSchema = z.object({
  kind: ConsentKindSchema,
  currentVersion: z.string(),
  granted: z.boolean(),
  acceptedVersion: z.string().nullable(),
  updatedAt: DateTimeSchema.nullable(),
});
export type ConsentState = z.infer<typeof ConsentStateSchema>;

export const ConsentsResponseSchema = z.object({
  items: z.array(ConsentStateSchema),
  // Obrigatórios ainda não aceitos na versão vigente.
  pending: z.array(ConsentKindSchema),
});
export type ConsentsResponse = z.infer<typeof ConsentsResponseSchema>;

export const UpdateConsentRequestSchema = z.object({
  kind: ConsentKindSchema,
  version: z.string().min(1).max(20),
  granted: z.boolean(),
});
export type UpdateConsentRequest = z.infer<typeof UpdateConsentRequestSchema>;

// Exclusão de conta: o app pede a confirmação digitada.
export const DeleteAccountRequestSchema = z.object({ confirm: z.literal('EXCLUIR') });
export type DeleteAccountRequest = z.infer<typeof DeleteAccountRequestSchema>;
