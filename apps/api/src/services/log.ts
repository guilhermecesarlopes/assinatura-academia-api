// Logs estruturados (uma linha JSON por evento), lidos no Workers Logs da Cloudflare.
// Sem dependência de HTTP.
//
// Regra (LGPD): nunca logar corpo de requisição/resposta, query string, cabeçalhos, e-mail, CPF,
// telefone, token ou segredo. Rotas entram pelo padrão (/gyms/:gymId), não pelo caminho real.
// Erros do Postgres trazem em `detail` os valores da linha (dados pessoais): só código e mensagem.

type Level = 'info' | 'warn' | 'error';
type Fields = Record<string, string | number | boolean | null | undefined>;

export function log(level: Level, event: string, fields: Fields = {}): void {
  const line = JSON.stringify({ level, event, ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

const MAX_MESSAGE = 300;

const pgCode = (err: unknown): string | undefined => {
  let cur: unknown = err;
  for (let i = 0; i < 5 && typeof cur === 'object' && cur !== null; i++) {
    if ('code' in cur && typeof cur.code === 'string') return cur.code;
    cur = 'cause' in cur ? cur.cause : undefined;
  }
  return undefined;
};

// Campos seguros de um erro: tipo, mensagem curta, código do Postgres e o topo da pilha.
export function errorFields(err: unknown): Fields {
  if (!(err instanceof Error)) return { errorName: typeof err };
  return {
    errorName: err.name,
    errorMessage: err.message.slice(0, MAX_MESSAGE),
    pgCode: pgCode(err),
    stack: err.stack?.split('\n').slice(1, 6).join(' | '),
  };
}
