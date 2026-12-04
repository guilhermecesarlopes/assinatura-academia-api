# 0004 — Autenticação e controle de acesso

Data: 2026-12-03 · Status: aceita

## Decisão

- **Better Auth** dentro da API (`/auth/*`), com o adaptador Drizzle no mesmo banco Neon.
- Login por **e-mail e senha** e **Google** (ativado quando `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` existem).
- **Web:** sessão por cookie. **App mobile:** plugin `bearer` (token no header `Authorization`).
- IDs gerados como **uuid v7** (`advanced.database.generateId`), igual ao resto do banco.
- `role` (athlete, gym_staff, admin) e `status` (active, blocked, deleted) são campos do usuário com
  `input: false`: ninguém escolhe o próprio papel no cadastro (testado).
- Controle de acesso na API: `requireAuth`, `requireRole(...)` e `requireGymRole(...)` (equipe da
  academia da rota; admin passa sempre). Sessão e vínculo são dependências injetáveis, para testar
  sem banco.

## Consequências

- Segredos por ambiente: `BETTER_AUTH_SECRET` (secret do Worker; em dev o `pnpm setup:env` gera).
  `BETTER_AUTH_URL` fica no `wrangler.toml` (não é segredo).
- **Risco — CPU no plano gratuito do Workers:** o hash de senha consome CPU, e o plano gratuito limita
  cada requisição a 10 ms. Se login ou cadastro falharem em staging com erro de limite de CPU, a saída é
  o Workers Paid (US$ 5/mês), antes de qualquer mudança no algoritmo de hash (que invalidaria senhas).
- Antes de publicar nas lojas: avaliar **Sign in with Apple** (exigido pela Apple quando há login com
  Google no app) e a verificação de e-mail (depende do envio de e-mails transacionais).
