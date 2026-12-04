import { z } from 'zod';

export const IdSchema = z.uuid();

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    // Só em erro interno (500): o usuário informa ao suporte, que acha o log por ele.
    requestId: z.string().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// Dinheiro sempre em centavos inteiros (nunca float).
export const CentsSchema = z.number().int().nonnegative();

export const LatitudeSchema = z.number().min(-90).max(90);
export const LongitudeSchema = z.number().min(-180).max(180);

// Datas trafegam como ISO 8601 com fuso.
export const DateTimeSchema = z.iso.datetime({ offset: true });

// "HH:MM" de 00:00 a 23:59.
export const TimeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use o formato HH:MM');

// Paginação por cursor (o cursor é opaco para o cliente).
export const CursorQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CursorQuery = z.infer<typeof CursorQuerySchema>;

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
