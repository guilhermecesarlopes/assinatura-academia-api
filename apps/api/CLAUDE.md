# apps/api — Hono em Cloudflare Workers

- Uma rota por recurso em src/routes/<recurso>.ts; montar em src/app.ts.
- Validar body/query/params com `validate(target, schema)` (src/middleware/validate.ts, zValidator com erro no formato da API) + schema de @assinatura-academia/contracts. Nunca confiar em entrada.
- Regra de negócio em src/services/ (funções puras que recebem `db`); rotas só traduzem HTTP.
- Banco: `createDb(c.env.DATABASE_URL)` de @assinatura-academia/db. Escrita em várias tabelas = `db.transaction`.
- Erros: lançar `HTTPException`; o handler em middleware/error.ts formata. Nunca expor stack.
- Novo segredo/variável: declarar em src/env.ts e em wrangler.toml (vars) ou `wrangler secret put`.
- Teste junto: test/<recurso>.test.ts usando `app.request(...)`.
- Autenticação: Better Auth em `src/auth.ts` (rotas `/auth/*`). Rota protegida usa `requireAuth`, `requireRole(...)` ou `requireGymRole(...)` de `middleware/auth.ts`; o usuário vem de `sessionUser(c)`. Nunca confiar em `role` vindo do cliente (ADR 0004).
- Consultas ao banco: importar operadores (`eq`, `and`...) de `@assinatura-academia/db`, nunca de `drizzle-orm` direto.
