import { z } from 'zod';
import { DateTimeSchema, IdSchema } from './common';

// Diário de saúde do atleta (peso, altura, IMC, % de gordura). Dado sensível (LGPD art. 11):
// só com o consentimento health_data ativo. O IMC é calculado pelo banco.

export const BodyFatMethodSchema = z.enum(['reported', 'deurenberg', 'navy']);
export type BodyFatMethod = z.infer<typeof BodyFatMethodSchema>;

export const BodyMetricSchema = z.object({
  id: IdSchema,
  measuredAt: DateTimeSchema,
  weightKg: z.number(),
  heightCm: z.number(),
  bmi: z.number().nullable(),
  bodyFatPct: z.number().nullable(),
  bodyFatMethod: BodyFatMethodSchema.nullable(),
});
export type BodyMetric = z.infer<typeof BodyMetricSchema>;

export const BodyMetricsQuerySchema = z.object({
  from: DateTimeSchema.optional(),
  to: DateTimeSchema.optional(),
});
export type BodyMetricsQuery = z.infer<typeof BodyMetricsQuerySchema>;

// Do mais antigo para o mais recente (pronto para gráfico). Até 500 pontos.
export const BodyMetricsResponseSchema = z.object({ items: z.array(BodyMetricSchema) });
export type BodyMetricsResponse = z.infer<typeof BodyMetricsResponseSchema>;

export const CreateBodyMetricRequestSchema = z
  .object({
    measuredAt: DateTimeSchema,
    weightKg: z.number().min(20).max(400).multipleOf(0.01),
    heightCm: z.number().min(100).max(250).multipleOf(0.1),
    bodyFatPct: z.number().min(2).max(70).multipleOf(0.1).optional(),
    bodyFatMethod: BodyFatMethodSchema.optional(),
  })
  .refine((b) => b.bodyFatMethod === undefined || b.bodyFatPct !== undefined, {
    message: 'informe bodyFatPct junto com o método',
    path: ['bodyFatPct'],
  });
export type CreateBodyMetricRequest = z.infer<typeof CreateBodyMetricRequestSchema>;
