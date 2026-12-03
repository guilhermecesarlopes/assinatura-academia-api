import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { DateTimeSchema, IdSchema, pageOf } from './common';

export const WorkoutSourceSchema = z.enum(['checkin', 'manual']);
export type WorkoutSource = z.infer<typeof WorkoutSourceSchema>;

export const WorkoutSchema = z.object({
  id: IdSchema,
  source: WorkoutSourceSchema,
  startedAt: DateTimeSchema,
  durationMin: z.number().int().min(1).max(600),
  gym: z.object({ id: IdSchema, name: z.string(), category: CategoryRefSchema }).nullable(),
  modality: z.string().nullable(),
});
export type Workout = z.infer<typeof WorkoutSchema>;

export const WorkoutsResponseSchema = pageOf(WorkoutSchema).extend({
  monthCount: z.number().int().nonnegative(),
  streakDays: z.number().int().nonnegative(),
});
export type WorkoutsResponse = z.infer<typeof WorkoutsResponseSchema>;
