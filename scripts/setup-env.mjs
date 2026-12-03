// Cria .env e apps/api/.dev.vars a partir do .env.example, com o DATABASE_URL do branch Neon pedido
// e um BETTER_AUTH_SECRET aleatório. Arquivos que já existem só ganham as chaves que faltam.
// Uso: pnpm setup:env [branch-neon]   (padrão: dev)   --force recria os arquivos do zero.
// A connection string vem do neonctl (login no navegador na primeira vez); nada é impresso no terminal.
import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const PROJECT_ID = 'divine-recipe-77484327';
const args = process.argv.slice(2);
const force = args.includes('--force');
const branch = args.find((a) => !a.startsWith('--')) ?? 'dev';
const targets = ['.env', 'apps/api/.dev.vars'];

// Chaves locais geradas na hora (nunca reaproveitar em staging/produção).
const generated = () => ({ BETTER_AUTH_SECRET: randomBytes(32).toString('base64') });
const hasKey = (text, key) => new RegExp(`^${key}=`, 'm').test(text);

const toCreate = targets.filter((t) => force || !existsSync(t));
const toComplete = targets.filter((t) => !toCreate.includes(t));

for (const t of toComplete) {
  const text = readFileSync(t, 'utf8');
  const missing = Object.entries(generated()).filter(([k]) => !hasKey(text, k));
  if (missing.length === 0) continue;
  const prefix = text.endsWith('\n') ? '' : '\n';
  appendFileSync(t, prefix + missing.map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  console.log(`Completado: ${t} (${missing.map(([k]) => k).join(', ')})`);
}

if (toCreate.length === 0) {
  console.log('Arquivos de ambiente prontos (use --force para recriar).');
  process.exit(0);
}

console.log(`Buscando a connection string do branch Neon "${branch}"...`);
const url = execSync(
  `npx --yes neonctl@latest connection-string ${branch} --project-id ${PROJECT_ID} --pooled`,
  { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] },
).trim();
if (!url.startsWith('postgres')) {
  console.error('Não foi possível obter a connection string.');
  process.exit(1);
}

const base = readFileSync('.env.example', 'utf8').replace(
  /^DATABASE_URL=.*$/m,
  `DATABASE_URL=${url}`,
);
for (const t of toCreate) {
  const extra = Object.entries(generated())
    .filter(([k]) => !hasKey(base, k))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  writeFileSync(t, base + (base.endsWith('\n') ? '' : '\n') + extra + '\n');
  console.log(`Criado: ${t}`);
}
