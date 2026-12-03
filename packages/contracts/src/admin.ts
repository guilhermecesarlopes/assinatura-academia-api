import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import { DateTimeSchema, IdSchema } from './common';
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
