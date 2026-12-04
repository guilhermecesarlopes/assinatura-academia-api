import { z } from 'zod';
import { CentsSchema, IdSchema } from './common';

// Bronze (1) < Prata (2) < Ouro (3): plano de rank N dá acesso a academias de rank <= N.
export const CategorySchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  rank: z.number().int().min(1).max(10),
  singleCheckinPriceCents: CentsSchema,
});
export type Category = z.infer<typeof CategorySchema>;

export const CategoryRefSchema = CategorySchema.pick({ id: true, name: true, rank: true });
export type CategoryRef = z.infer<typeof CategoryRefSchema>;

export const canAccessCategory = (planRank: number, gymRank: number): boolean =>
  planRank >= gymRank;

export const CategoriesResponseSchema = z.object({ items: z.array(CategorySchema) });
export type CategoriesResponse = z.infer<typeof CategoriesResponseSchema>;
