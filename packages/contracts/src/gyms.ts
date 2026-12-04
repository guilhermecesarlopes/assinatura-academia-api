import { z } from 'zod';
import { CategoryRefSchema } from './categories';
import {
  CursorQuerySchema,
  DateTimeSchema,
  IdSchema,
  LatitudeSchema,
  LongitudeSchema,
  TimeOfDaySchema,
  pageOf,
} from './common';

export const GymStatusSchema = z.enum(['pending', 'approved', 'rejected', 'suspended']);
export type GymStatus = z.infer<typeof GymStatusSchema>;

// Lotação exibida ao atleta: sempre com texto e ícone, nunca só cor.
export const OccupancyLevelSchema = z.enum(['free', 'filling', 'full', 'closed']);
export type OccupancyLevel = z.infer<typeof OccupancyLevelSchema>;

export const SlotOccupancySchema = z.object({
  slotStart: DateTimeSchema,
  capacity: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  level: OccupancyLevelSchema,
});
export type SlotOccupancy = z.infer<typeof SlotOccupancySchema>;

export const occupancyLevel = (used: number, capacity: number): OccupancyLevel => {
  if (capacity <= 0) return 'closed';
  if (used >= capacity) return 'full';
  if (capacity - used <= Math.max(3, Math.ceil(capacity * 0.2))) return 'filling';
  return 'free';
};

// Fotos da academia. path é relativo à API (GET /gym-photos/:id, público e com cache longo):
// o web usa pelo proxy (/api + path) e o app com a URL da API na frente.
export const MAX_GYM_PHOTOS = 8;
export const MAX_GYM_PHOTO_BYTES = 2 * 1024 * 1024;
export const GymPhotoTypeSchema = z.enum(['image/jpeg', 'image/png', 'image/webp']);
export type GymPhotoType = z.infer<typeof GymPhotoTypeSchema>;

export const GymPhotoSchema = z.object({
  id: IdSchema,
  path: z.string().startsWith('/gym-photos/'),
  // Foto da fachada: no máximo uma por academia; obrigatória para aprovar. Vem primeiro na lista.
  isFacade: z.boolean(),
});
export type GymPhoto = z.infer<typeof GymPhotoSchema>;

export const GymSummarySchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  category: CategoryRefSchema,
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  distanceM: z.number().int().nonnegative(),
  modalities: z.array(z.string()),
  occupancyNow: SlotOccupancySchema.nullable(),
  // Foto da fachada (miniatura da lista e do mapa); null enquanto a academia não enviou.
  facadePhoto: GymPhotoSchema.nullable(),
});
export type GymSummary = z.infer<typeof GymSummarySchema>;

export const GymSearchQuerySchema = CursorQuerySchema.extend({
  lat: z.coerce.number().pipe(LatitudeSchema),
  lng: z.coerce.number().pipe(LongitudeSchema),
  radiusKm: z.coerce.number().min(0.5).max(50).default(5),
  categoryId: IdSchema.optional(),
  modalityId: IdSchema.optional(),
});
export type GymSearchQuery = z.infer<typeof GymSearchQuerySchema>;

export const GymSearchResponseSchema = pageOf(GymSummarySchema);
export type GymSearchResponse = z.infer<typeof GymSearchResponseSchema>;

// A posição do atleta entra no detalhe para devolver a distância até a academia.
export const GymDetailQuerySchema = z.object({
  lat: z.coerce.number().pipe(LatitudeSchema),
  lng: z.coerce.number().pipe(LongitudeSchema),
});
export type GymDetailQuery = z.infer<typeof GymDetailQuerySchema>;

export const GymDetailSchema = GymSummarySchema.extend({
  addressLine: z.string(),
  city: z.string(),
  state: z.string(),
  checkinRadiusM: z.number().int(),
  todaySlots: z.array(SlotOccupancySchema),
  photos: z.array(GymPhotoSchema),
});
export type GymDetail = z.infer<typeof GymDetailSchema>;

// Modalidades do catálogo (cadastro da academia e filtro do mapa).
export const ModalitySchema = z.object({ id: IdSchema, name: z.string().min(1) });
export type Modality = z.infer<typeof ModalitySchema>;

export const ModalitiesResponseSchema = z.object({ items: z.array(ModalitySchema) });
export type ModalitiesResponse = z.infer<typeof ModalitiesResponseSchema>;

// Perfil da academia visto e editado pela equipe (dono e gestor). Endereço e localização não
// mudam por aqui: afetam o geofence e a análise da plataforma (pedir ao suporte).
export const GymProfileSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  slug: z.string().min(1),
  status: GymStatusSchema,
  category: CategoryRefSchema,
  phone: z.string().nullable(),
  addressLine: z.string(),
  city: z.string(),
  state: z.string(),
  postalCode: z.string(),
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  checkinRadiusM: z.number().int(),
  modalities: z.array(ModalitySchema),
  photos: z.array(GymPhotoSchema),
});
export type GymProfile = z.infer<typeof GymProfileSchema>;

export const UpdateGymProfileRequestSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().regex(/^\+?\d{10,13}$/),
    checkinRadiusM: z.number().int().min(30).max(1000),
    modalityIds: z.array(IdSchema).min(1).max(20),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nada para alterar' });
export type UpdateGymProfileRequest = z.infer<typeof UpdateGymProfileRequestSchema>;

// Cadastro da academia parceira. Os dados bancários são a conta do repasse (ADR 0005): ficam
// numa tabela que só o admin lê e nunca vão para logs.
export const BankAccountSchema = z.object({
  holderName: z.string().trim().min(3).max(120),
  holderDocument: z.string().regex(/^(\d{11}|\d{14})$/, 'CPF ou CNPJ só com dígitos'),
  bankCode: z.string().regex(/^\d{3}$/),
  branch: z.string().regex(/^\d{1,5}$/),
  account: z.string().regex(/^\d{1,13}$/),
  accountDigit: z.string().regex(/^[0-9xX]{1,2}$/),
  type: z.enum(['checking', 'savings']),
});
export type BankAccount = z.infer<typeof BankAccountSchema>;

export const GymRegistrationRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  legalName: z.string().trim().min(2).max(160),
  cnpj: z.string().regex(/^\d{14}$/, 'CNPJ só com dígitos'),
  phone: z.string().regex(/^\+?\d{10,13}$/),
  addressLine: z.string().trim().min(3).max(200),
  city: z.string().trim().min(2).max(100),
  state: z.string().regex(/^[A-Z]{2}$/),
  postalCode: z.string().regex(/^\d{8}$/),
  latitude: LatitudeSchema,
  longitude: LongitudeSchema,
  requestedCategoryId: IdSchema,
  modalityIds: z.array(IdSchema).min(1).max(20),
  defaultHourlyCapacity: z.number().int().min(1).max(500),
  checkinRadiusM: z.number().int().min(30).max(1000).default(150),
  bankAccount: BankAccountSchema,
});
export type GymRegistrationRequest = z.infer<typeof GymRegistrationRequestSchema>;

export const GymRegistrationResponseSchema = z.object({
  id: IdSchema,
  slug: z.string(),
  status: GymStatusSchema,
});
export type GymRegistrationResponse = z.infer<typeof GymRegistrationResponseSchema>;

const minutes = (t: string): number => {
  const [h = '0', m = '0'] = t.split(':');
  return Number(h) * 60 + Number(m);
};

export const CapacityRuleSchema = z
  .object({
    startTime: TimeOfDaySchema,
    endTime: TimeOfDaySchema,
    capacity: z.number().int().min(0).max(500),
  })
  .refine((r) => minutes(r.endTime) > minutes(r.startTime), {
    message: 'O fim deve ser depois do início',
    path: ['endTime'],
  });
export type CapacityRule = z.infer<typeof CapacityRuleSchema>;

// Substitui as regras de um dia da semana (0 = domingo). Faixas não podem se sobrepor.
export const CapacityDayRequestSchema = z
  .object({
    weekday: z.number().int().min(0).max(6),
    rules: z.array(CapacityRuleSchema).max(24),
  })
  .refine(
    (d) => {
      const sorted = [...d.rules].sort((a, b) => minutes(a.startTime) - minutes(b.startTime));
      return sorted.every((r, i) => {
        const prev = sorted[i - 1];
        return prev === undefined || minutes(r.startTime) >= minutes(prev.endTime);
      });
    },
    { message: 'As faixas de horário não podem se sobrepor', path: ['rules'] },
  );
export type CapacityDayRequest = z.infer<typeof CapacityDayRequestSchema>;

export const DefaultCapacityRequestSchema = z.object({
  defaultHourlyCapacity: z.number().int().min(1).max(500),
});
export type DefaultCapacityRequest = z.infer<typeof DefaultCapacityRequestSchema>;

// Configuração de capacidade da academia: padrão por hora + faixas dos 7 dias (0 = domingo).
// Horário sem faixa usa o padrão; faixa com capacidade 0 fecha o horário.
export const GymCapacitySchema = z.object({
  gymId: IdSchema,
  timezone: z.string(),
  defaultHourlyCapacity: z.number().int().min(1).max(500),
  days: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        rules: z.array(CapacityRuleSchema),
      }),
    )
    .length(7),
});
export type GymCapacity = z.infer<typeof GymCapacitySchema>;
