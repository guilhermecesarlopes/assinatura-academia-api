import type { GymMemberRole, UserRole } from '@assinatura-academia/contracts';
import { IdSchema } from '@assinatura-academia/contracts';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { Env, SessionUser } from '../env';

// Resolve a sessão uma vez por requisição e guarda no contexto.
export async function currentUser(c: Context<Env>): Promise<SessionUser | null> {
  const cached = c.get('user');
  if (cached !== undefined) return cached;
  const user = await c.get('deps').resolveSession(c.req.raw.headers, c.env);
  c.set('user', user);
  return user;
}

export function sessionUser(c: Context<Env>): SessionUser {
  const user = c.get('user');
  if (!user) throw new HTTPException(401, { message: 'Faça login para continuar' });
  return user;
}

export const requireAuth = createMiddleware<Env>(async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw new HTTPException(401, { message: 'Faça login para continuar' });
  if (user.status !== 'active') throw new HTTPException(403, { message: 'Conta bloqueada' });
  await next();
});

export const requireRole = (...roles: UserRole[]) =>
  createMiddleware<Env>(async (c, next) => {
    const user = await currentUser(c);
    if (!user) throw new HTTPException(401, { message: 'Faça login para continuar' });
    if (user.status !== 'active') throw new HTTPException(403, { message: 'Conta bloqueada' });
    if (!roles.includes(user.role)) throw new HTTPException(403, { message: 'Sem permissão' });
    await next();
  });

// Rotas /gym/:gymId/*: o usuário precisa ser da equipe daquela academia, com um dos papéis.
// Admin passa sempre (suporte).
export const requireGymRole = (...roles: GymMemberRole[]) =>
  createMiddleware<Env>(async (c, next) => {
    const user = await currentUser(c);
    if (!user) throw new HTTPException(401, { message: 'Faça login para continuar' });
    if (user.status !== 'active') throw new HTTPException(403, { message: 'Conta bloqueada' });
    if (user.role === 'admin') {
      c.set('gymRole', null);
      await next();
      return;
    }
    const gymId = IdSchema.safeParse(c.req.param('gymId'));
    if (!gymId.success) throw new HTTPException(404, { message: 'Academia não encontrada' });
    const role = await c.get('deps').gymRoleOf(c.env, gymId.data, user.id);
    if (!role || !roles.includes(role)) {
      throw new HTTPException(403, { message: 'Sem permissão nesta academia' });
    }
    c.set('gymRole', role);
    await next();
  });
