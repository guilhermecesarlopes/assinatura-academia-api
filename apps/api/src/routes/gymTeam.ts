import {
  AddGymMemberRequestSchema,
  ChangeGymMemberRoleRequestSchema,
  IdSchema,
} from '@assinatura-academia/contracts';
import { createDb } from '@assinatura-academia/db';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { Env } from '../env';
import { requireGymRole, sessionUser } from '../middleware/auth';
import { ApiFailure } from '../middleware/error';
import { validate } from '../middleware/validate';
import type { ActorRole, TeamFailure } from '../services/team';
import { addMember, changeMemberRole, listMembers, removeMember } from '../services/team';

// Equipe da academia. Montado em /gyms/:gymId/members. Dono e gestor gerenciam.
const leaders = requireGymRole('owner', 'manager');
const gymParam = validate('param', z.object({ gymId: IdSchema }));
const memberParams = validate('param', z.object({ gymId: IdSchema, userId: IdSchema }));

// Admin passa pelo requireGymRole com gymRole null e age como dono.
const actorOf = (c: Context<Env>): { id: string; role: ActorRole } => ({
  id: sessionUser(c).id,
  role: c.get('gymRole') ?? 'admin',
});

const fail = (reason: TeamFailure): never => {
  switch (reason) {
    case 'gym_not_found':
      throw new HTTPException(404, { message: 'Academia não encontrada' });
    case 'member_not_found':
      throw new HTTPException(404, { message: 'Esta pessoa não faz parte da equipe' });
    case 'user_not_found':
      throw new HTTPException(404, {
        message: 'Nenhuma conta ativa com esse e-mail. Peça para a pessoa criar a conta no app.',
      });
    case 'forbidden':
      throw new HTTPException(403, { message: 'Seu papel não permite esta mudança na equipe' });
    case 'already_member':
      throw new ApiFailure(409, 'conflict', 'Esta pessoa já faz parte da equipe');
    case 'gym_not_active':
      throw new ApiFailure(409, 'conflict', 'A equipe só pode ser montada depois da aprovação');
  }
};

export const gymTeam = new Hono<Env>()
  .get('/', leaders, gymParam, async (c) =>
    c.json(await listMembers(createDb(c.env.DATABASE_URL), c.req.valid('param').gymId)),
  )
  .post('/', leaders, gymParam, validate('json', AddGymMemberRequestSchema), async (c) => {
    const result = await addMember(
      createDb(c.env.DATABASE_URL),
      c.req.valid('param').gymId,
      c.req.valid('json'),
      actorOf(c),
    );
    return result.ok ? c.json(result.value, 201) : fail(result.reason);
  })
  .patch(
    '/:userId',
    leaders,
    memberParams,
    validate('json', ChangeGymMemberRoleRequestSchema),
    async (c) => {
      const { gymId, userId } = c.req.valid('param');
      const result = await changeMemberRole(
        createDb(c.env.DATABASE_URL),
        gymId,
        userId,
        c.req.valid('json').role,
        actorOf(c),
      );
      return result.ok ? c.json(result.value) : fail(result.reason);
    },
  )
  .delete('/:userId', leaders, memberParams, async (c) => {
    const { gymId, userId } = c.req.valid('param');
    const result = await removeMember(createDb(c.env.DATABASE_URL), gymId, userId, actorOf(c));
    return result.ok ? c.body(null, 204) : fail(result.reason);
  });
