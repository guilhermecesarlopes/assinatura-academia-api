import type { GymMemberRole, UserRole } from '@assinatura-academia/contracts';
import type { AppmaxClient } from './services/appmax';

// Bindings disponíveis no Worker. Adicione aqui todo segredo/variável nova.
export type Bindings = {
  DATABASE_URL: string;
  APP_VERSION: string;
  ALLOWED_ORIGIN: string;
  // Segredos do Better Auth: em dev via .dev.vars; em staging/produção via secret do Worker.
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  // Appmax (ADR 0005). URLs no wrangler.toml (sandbox ou produção); chaves como secret do Worker
  // (em dev, no .dev.vars). Sem chaves, as rotas de pagamento respondem 503.
  APPMAX_AUTH_URL: string;
  APPMAX_API_URL: string;
  APPMAX_CLIENT_ID?: string;
  // Script de tokenização do cartão (appmax.js) do ambiente e o external_id da instalação.
  // Não são segredos: vão para o front em GET /payments/config.
  APPMAX_SCRIPT_URL: string;
  APPMAX_EXTERNAL_ID?: string;
  APPMAX_CLIENT_SECRET?: string;
  // Segredo (32 a 64 caracteres) configurado no painel da Appmax para assinar os webhooks.
  APPMAX_WEBHOOK_SECRET?: string;
  // Fotos das academias (R2). Sem o binding, as rotas de foto respondem 503.
  PHOTOS?: R2Bucket;
  // E-mails transacionais (Resend). Sem a chave, a fila marca os e-mails como pulados.
  RESEND_API_KEY?: string;
  EMAIL_FROM: string;
  // Só em dev/staging: manda todo e-mail para este endereço (conta do Resend sem domínio).
  EMAIL_TEST_RECIPIENT?: string;
};

export type SessionUser = {
  id: string;
  role: UserRole;
  status: 'active' | 'blocked' | 'deleted';
};

// Dependências injetáveis (os testes trocam por versões em memória).
export type Deps = {
  resolveSession: (headers: Headers, env: Bindings) => Promise<SessionUser | null>;
  gymRoleOf: (env: Bindings, gymId: string, userId: string) => Promise<GymMemberRole | null>;
  // Cliente da Appmax (null = chaves não configuradas). Os testes injetam um falso.
  appmax: (env: Bindings) => AppmaxClient | null;
};

export type Env = {
  Bindings: Bindings;
  Variables: {
    deps: Deps;
    user: SessionUser | null | undefined;
    gymRole: GymMemberRole | null;
    requestId: string;
  };
};
