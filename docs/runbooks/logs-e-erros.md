# Logs e erros da API

## Onde ver

- **Painel:** Cloudflare (conta b4a) → Workers & Pages → `assinatura-academia-api-staging` (ou o
  de produção) → **Logs**. Os logs ficam guardados porque `observability` está ligado no
  `wrangler.toml`.
- **Ao vivo:** na pasta apps/api, rodar `npx wrangler tail --env staging --format pretty`.

## Formato

Uma linha JSON por evento, gerada por `apps/api/src/services/log.ts`:

| event          | Quando                 | Campos                                                         |
| -------------- | ---------------------- | -------------------------------------------------------------- |
| `http.request` | toda requisição        | requestId, method, route (padrão, sem ids), status, durationMs |
| `http.error`   | erro não tratado (500) | requestId, route, errorName, errorMessage, pgCode, stack       |
| `cron.failed`  | tarefa do cron falhou  | task, errorName, errorMessage, pgCode, stack                   |

## Achar o erro que o usuário viu

Todo erro 500 devolve `error.requestId` (o mesmo valor do cabeçalho `x-request-id`). Peça ao usuário
o código ou o print da tela e filtre os logs por `requestId`.

## O que nunca vai para o log (LGPD)

- corpo de requisição ou resposta, query string, cabeçalhos e tokens;
- e-mail, CPF, telefone;
- `detail` dos erros do Postgres, que traz os valores da linha.

Use sempre `log()` e `errorFields()`. Não chame `console.*` direto.

## Próximo passo (quando houver conta)

Alerta por e-mail ou Slack quando `http.error` ou `cron.failed` aparecerem: um Sentry (plano
gratuito) ou um Logpush para um destino com alertas. Isso depende de criar a conta.
