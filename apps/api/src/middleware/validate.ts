import { zValidator } from '@hono/zod-validator';
import { HTTPException } from 'hono/http-exception';
import type { ValidationTargets } from 'hono';
import { z } from 'zod';

// Mensagens padrão do Zod em português (as mensagens escritas nos contratos têm prioridade).
z.config(z.locales.pt());

// zValidator com erro no formato padrão da API ({ error: { code, message } }), em português e
// sem expor a estrutura interna do Zod.
export const validate = <T extends z.ZodType, Target extends keyof ValidationTargets>(
  target: Target,
  schema: T,
) =>
  zValidator(target, schema, (result) => {
    if (!result.success) {
      const issue = result.error.issues[0];
      const field = issue?.path.join('.') ?? '';
      const message = issue ? `${field ? `${field}: ` : ''}${issue.message}` : 'Dados inválidos';
      throw new HTTPException(400, { message });
    }
  });
