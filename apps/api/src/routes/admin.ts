import type { IntegrationStatus } from '@assinatura-academia/contracts';
import {
  AdminAthletesQuerySchema,
  BlockAthleteRequestSchema,
  AdminGymsQuerySchema,
  AuditLogsQuerySchema,
  CreateCategoryRequestSchema,
  CreatePayoutRuleRequestSchema,
  CreatePlanRequestSchema,
  GymReviewDecisionSchema,
  ClosePayoutsRequestSchema,
  IdSchema,
  MarkPayoutFailedRequestSchema,
  MarkPayoutPaidRequestSchema,
  PayoutsQuerySchema,
  ReportQuerySchema,
  UpdateCategoryRequestSchema,
  UpdatePlanRequestSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import { AppmaxError, appmaxEnvironment, appmaxFromEnv } from '../services/appmax';
import type { AthleteStatusChange } from '../services/athletes';
import { getAthlete, listAthletes, setAthleteBlocked } from '../services/athletes';
import { listAuditLogs } from '../services/audit';
import type { CategoryChangeResult, PlanChangeResult } from '../services/catalogAdmin';
import {
  createCategory,
  createPlan,
  listAdminPlans,
  updateCategory,
  updatePlan,
} from '../services/catalogAdmin';
import { adminDashboard } from '../services/dashboard';
import { getGymForAdmin, listGymsForAdmin, reviewGym } from '../services/gymRegistration';
import { decodeOffsetCursor } from '../services/pagination';
import { createPayoutRule, listPayoutRules } from '../services/payoutRules';
import { payoutEntriesCsv, revenueCsv } from '../services/reports';
import type { PayoutDecisionResult } from '../services/payouts';
import {
  closePayouts,
  getPayoutForAdmin,
  listPayouts,
  markPayoutFailed,
  markPayoutPaid,
} from '../services/payouts';

const gymParam = validate('param', z.object({ gymId: IdSchema }));
const gymNotFound = () => new HTTPException(404, { message: 'Academia não encontrada' });
const payoutParam = validate('param', z.object({ payoutId: IdSchema }));
const payoutNotFound = () => new HTTPException(404, { message: 'Repasse não encontrado' });
const athleteParam = validate('param', z.object({ userId: IdSchema }));
const athleteNotFound = () => new HTTPException(404, { message: 'Atleta não encontrado' });
const athleteChange = (result: AthleteStatusChange) => {
  if (result.ok) return;
  if (result.reason === 'not_found') throw athleteNotFound();
  throw new ApiFailure(409, 'conflict', 'Esta ação não vale para o status atual da conta');
};
const categoryParam = validate('param', z.object({ categoryId: IdSchema }));
const categoryNotFound = () => new HTTPException(404, { message: 'Categoria não encontrada' });
const categoryChange = (result: CategoryChangeResult) => {
  if (result.ok) return result.category;
  if (result.reason === 'not_found') throw categoryNotFound();
  throw new ApiFailure(409, 'conflict', 'Já existe categoria com esse nome ou nível');
};
const planParam = validate('param', z.object({ planId: IdSchema }));
const planChange = (result: PlanChangeResult) => {
  if (result.ok) return result.plan;
  if (result.reason === 'category_not_found') throw categoryNotFound();
  throw new HTTPException(404, { message: 'Plano não encontrado' });
};
const payoutDecision = (result: PayoutDecisionResult) => {
  if (result.ok) return result.payout;
  if (result.reason === 'not_found') throw payoutNotFound();
  throw new ApiFailure(409, 'conflict', 'Esta ação não vale para o status atual do repasse');
};

const csvResponse = (c: Context<Env>, filename: string, body: string) =>
  c.body(body, 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'no-store',
  });

// Rotas do admin da plataforma. Todas exigem papel admin.
export const admin = new Hono<Env>()
  .use('*', requireRole('admin'))
  // Números do momento para a tela inicial do painel.
  .get('/dashboard', async (c) =>
    c.json(await adminDashboard(createDb(c.env.DATABASE_URL), new Date())),
  )
  // Catálogo: categorias e planos. Preço de plano não muda depois de criado (ver contrato).
  .post('/categories', validate('json', CreateCategoryRequestSchema), async (c) => {
    const result = await createCategory(
      createDb(c.env.DATABASE_URL),
      c.req.valid('json'),
      sessionUser(c).id,
    );
    return c.json(categoryChange(result), 201);
  })
  .patch(
    '/categories/:categoryId',
    categoryParam,
    validate('json', UpdateCategoryRequestSchema),
    async (c) => {
      const result = await updateCategory(
        createDb(c.env.DATABASE_URL),
        c.req.valid('param').categoryId,
        c.req.valid('json'),
        sessionUser(c).id,
        new Date(),
      );
      return c.json(categoryChange(result));
    },
  )
  .get('/plans', async (c) => c.json(await listAdminPlans(createDb(c.env.DATABASE_URL))))
  .post('/plans', validate('json', CreatePlanRequestSchema), async (c) => {
    const result = await createPlan(
      createDb(c.env.DATABASE_URL),
      c.req.valid('json'),
      sessionUser(c).id,
    );
    return c.json(planChange(result), 201);
  })
  .patch('/plans/:planId', planParam, validate('json', UpdatePlanRequestSchema), async (c) => {
    const result = await updatePlan(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').planId,
      c.req.valid('json'),
      sessionUser(c).id,
      new Date(),
    );
    return c.json(planChange(result));
  })
  // Atletas (suporte): busca, ficha e bloqueio.
  .get('/athletes', validate('query', AdminAthletesQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(await listAthletes(createDb(c.env.DATABASE_URL), query, offset));
  })
  .get('/athletes/:userId', athleteParam, async (c) => {
    const athlete = await getAthlete(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').userId,
      new Date(),
    );
    if (!athlete) throw athleteNotFound();
    return c.json(athlete);
  })
  .post(
    '/athletes/:userId/block',
    athleteParam,
    validate('json', BlockAthleteRequestSchema),
    async (c) => {
      const db = createDb(c.env.DATABASE_URL);
      const { userId } = c.req.valid('param');
      const now = new Date();
      athleteChange(
        await setAthleteBlocked(db, {
          userId,
          blocked: true,
          reason: c.req.valid('json').reason,
          actorId: sessionUser(c).id,
          now,
        }),
      );
      const athlete = await getAthlete(db, userId, now);
      if (!athlete) throw athleteNotFound();
      return c.json(athlete);
    },
  )
  .post('/athletes/:userId/unblock', athleteParam, async (c) => {
    const db = createDb(c.env.DATABASE_URL);
    const { userId } = c.req.valid('param');
    const now = new Date();
    athleteChange(
      await setAthleteBlocked(db, { userId, blocked: false, actorId: sessionUser(c).id, now }),
    );
    const athlete = await getAthlete(db, userId, now);
    if (!athlete) throw athleteNotFound();
    return c.json(athlete);
  })
  // Fila de análise e gestão das academias.
  .get('/gyms', validate('query', AdminGymsQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(await listGymsForAdmin(createDb(c.env.DATABASE_URL), query, offset));
  })
  .get('/gyms/:gymId', gymParam, async (c) => {
    const gym = await getGymForAdmin(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId);
    if (!gym) throw gymNotFound();
    return c.json(gym);
  })
  .post('/gyms/:gymId/review', gymParam, validate('json', GymReviewDecisionSchema), async (c) => {
    const db = createDb(c.env.DATABASE_URL);
    const { gymId } = c.req.valid('param');
    const result = await reviewGym(db, gymId, c.req.valid('json'), sessionUser(c).id, new Date());
    if (!result.ok) {
      if (result.reason === 'not_found') throw gymNotFound();
      if (result.reason === 'category_not_found') {
        throw new HTTPException(400, { message: 'categoryId: categoria não encontrada' });
      }
      if (result.reason === 'facade_missing') {
        throw new ApiFailure(
          422,
          'facade_missing',
          'A academia precisa enviar a foto da fachada antes de ser aprovada',
        );
      }
      throw new ApiFailure(
        409,
        'conflict',
        'Esta decisão não vale para o status atual da academia',
      );
    }
    const gym = await getGymForAdmin(db, gymId);
    if (!gym) throw gymNotFound();
    return c.json(gym);
  })
  .get('/payout-rules', async (c) => c.json(await listPayoutRules(createDb(c.env.DATABASE_URL))))
  .post('/payout-rules', validate('json', CreatePayoutRuleRequestSchema), async (c) => {
    const result = await createPayoutRule(
      createDb(c.env.DATABASE_URL),
      c.req.valid('json'),
      sessionUser(c).id,
      new Date(),
    );
    if (result.ok) return c.json(result.rule, 201);
    if (result.reason === 'category_not_found') {
      throw new HTTPException(404, { message: 'Categoria não encontrada' });
    }
    if (result.reason === 'duplicate') {
      throw new ApiFailure(409, 'conflict', 'Já existe regra desta categoria com essa data');
    }
    throw new HTTPException(400, { message: 'effectiveFrom: a vigência não pode ser no passado' });
  })
  // Liquidação dos repasses (ADR 0005).
  .get('/payouts', validate('query', PayoutsQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(await listPayouts(createDb(c.env.DATABASE_URL), query, offset));
  })
  .post('/payouts/close', validate('json', ClosePayoutsRequestSchema), async (c) => {
    const result = await closePayouts(
      createDb(c.env.DATABASE_URL),
      c.req.valid('json').periodEnd,
      sessionUser(c).id,
      new Date(),
    );
    if (!result.ok) {
      throw new HTTPException(400, { message: 'periodEnd: feche só dias que já acabaram' });
    }
    return c.json({ items: result.items }, result.items.length > 0 ? 201 : 200);
  })
  .get('/payouts/:payoutId', payoutParam, async (c) => {
    const payout = await getPayoutForAdmin(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').payoutId,
    );
    if (!payout) throw payoutNotFound();
    return c.json(payout);
  })
  .post(
    '/payouts/:payoutId/paid',
    payoutParam,
    validate('json', MarkPayoutPaidRequestSchema),
    async (c) => {
      const result = await markPayoutPaid(
        createDb(c.env.DATABASE_URL),
        c.req.valid('param').payoutId,
        c.req.valid('json').reference,
        sessionUser(c).id,
        new Date(),
      );
      return c.json(payoutDecision(result));
    },
  )
  .post(
    '/payouts/:payoutId/failed',
    payoutParam,
    validate('json', MarkPayoutFailedRequestSchema),
    async (c) => {
      const result = await markPayoutFailed(
        createDb(c.env.DATABASE_URL),
        c.req.valid('param').payoutId,
        c.req.valid('json').reason,
        sessionUser(c).id,
        new Date(),
      );
      return c.json(payoutDecision(result));
    },
  )
  // Relatórios financeiros (CSV para Excel).
  .get('/reports/revenue.csv', validate('query', ReportQuerySchema), async (c) => {
    const q = c.req.valid('query');
    return csvResponse(
      c,
      `receita_${q.from}_${q.to}.csv`,
      await revenueCsv(createDb(c.env.DATABASE_URL), q),
    );
  })
  .get('/reports/payouts.csv', validate('query', ReportQuerySchema), async (c) => {
    const q = c.req.valid('query');
    return csvResponse(
      c,
      `repasses_${q.from}_${q.to}.csv`,
      await payoutEntriesCsv(createDb(c.env.DATABASE_URL), q),
    );
  })
  .get('/audit-logs', validate('query', AuditLogsQuerySchema), async (c) => {
    const { cursor, ...query } = c.req.valid('query');
    const offset = decodeOffsetCursor(cursor);
    if (offset === null) throw new HTTPException(400, { message: 'cursor: inválido' });
    return c.json(await listAuditLogs(createDb(c.env.DATABASE_URL), query, offset));
  })
  .get('/integrations/appmax', async (c) => {
    const client = appmaxFromEnv(c.env);
    const body: IntegrationStatus = {
      provider: 'appmax',
      environment: appmaxEnvironment(c.env),
      configured: client !== null,
      authenticated: false,
      error: client ? null : 'APPMAX_CLIENT_ID/APPMAX_CLIENT_SECRET não configurados',
    };
    if (client) {
      try {
        await client.ping();
        body.authenticated = true;
      } catch (err) {
        body.error = err instanceof AppmaxError ? `${err.message} (${err.status})` : 'Erro de rede';
      }
    }
    return c.json(body);
  });
