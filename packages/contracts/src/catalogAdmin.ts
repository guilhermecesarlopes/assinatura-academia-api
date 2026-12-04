import { z } from 'zod';
import { CategorySchema } from './categories';
import { DateTimeSchema, IdSchema } from './common';
import { BillingIntervalSchema, PlanSchema } from './plans';

// Gestão do catálogo pelo admin: categorias (preço do check-in avulso) e planos.
//
// O preço de um plano NÃO muda depois de criado: a recorrência na Appmax continua cobrando o
// valor do pedido original. Para mudar o preço, cria-se um plano novo e desativa-se o antigo;
// quem já assina segue no preço antigo. Desativar só tira o plano da vitrine e impede novas
// assinaturas. O preço do avulso pode mudar: vale para as próximas compras.

// Valores em centavos aceitos pelo painel: de R$ 1,00 a R$ 10.000,00.
const PriceCentsSchema = z.number().int().min(100).max(1_000_000);
const NameSchema = z.string().trim().min(2).max(60);

export const CreateCategoryRequestSchema = z.object({
  name: NameSchema,
  rank: CategorySchema.shape.rank,
  singleCheckinPriceCents: PriceCentsSchema,
});
export type CreateCategoryRequest = z.infer<typeof CreateCategoryRequestSchema>;

// rank não muda: define o acesso das assinaturas e academias já existentes.
export const UpdateCategoryRequestSchema = z
  .object({ name: NameSchema, singleCheckinPriceCents: PriceCentsSchema })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nada para alterar' });
export type UpdateCategoryRequest = z.infer<typeof UpdateCategoryRequestSchema>;

export const AdminPlanSchema = PlanSchema.extend({
  active: z.boolean(),
  // Assinaturas vivas (aguardando pagamento, ativas ou atrasadas) neste plano.
  liveSubscriptions: z.number().int().nonnegative(),
  createdAt: DateTimeSchema,
});
export type AdminPlan = z.infer<typeof AdminPlanSchema>;

export const AdminPlansResponseSchema = z.object({ items: z.array(AdminPlanSchema) });
export type AdminPlansResponse = z.infer<typeof AdminPlansResponseSchema>;

export const CreatePlanRequestSchema = z.object({
  categoryId: IdSchema,
  name: NameSchema,
  priceCents: PriceCentsSchema,
  interval: BillingIntervalSchema,
});
export type CreatePlanRequest = z.infer<typeof CreatePlanRequestSchema>;

// Sem preço nem categoria (ver acima): só nome e se aparece na vitrine.
export const UpdatePlanRequestSchema = z
  .object({ name: NameSchema, active: z.boolean() })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nada para alterar' });
export type UpdatePlanRequest = z.infer<typeof UpdatePlanRequestSchema>;
