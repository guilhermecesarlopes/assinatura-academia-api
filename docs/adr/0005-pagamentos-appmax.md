# 0005 — Pagamentos com a Appmax; a plataforma recebe e repassa por check-in

Data: 2026-12-04 · Status: aceita · Substitui o plano inicial com o Pagar.me

## Contexto

O plano inicial era o Pagar.me, com split da cobrança direto para a academia. Optamos pela Appmax,
onde já temos conta. Pela documentação (https://docs.appmax.com.br):

- **Assinatura recorrente:** existe, em beta. Nasce de um pedido aprovado e cobra o cartão a cada
  ciclo. Cada renovação gera um pedido novo.
- **Split:** existe só pedido a pedido, antes da aprovação, para recebedores que passaram por KYC
  (selfie). Não há split nas renovações automáticas.
- **Pix, cartão e boleto avulsos:** existem. O cartão é tokenizado no front pelo script da Appmax,
  que também coleta o IP exigido no cadastro do cliente.
- **Webhooks:** com assinatura HMAC-SHA256 no header `Signature`. Não há id de evento e a ordem
  das entregas não é garantida.

O nosso modelo paga a academia **por check-in confirmado** (`payout_entries`). O crédito avulso é
comprado antes de o atleta escolher a academia. Mesmo com split nas renovações, o valor de cada
academia só é conhecido depois do uso.

## Decisão

- **A Appmax recebe tudo na conta da plataforma:** assinaturas e pacotes avulsos. Não usamos o
  split da Appmax.
- **Repasse por uso:**
  - cada check-in confirmado lança o valor da academia em `payout_entries`;
  - o fechamento periódico (`payouts`) paga cada academia.
- **Forma do pagamento às academias:** transferência pela Appmax, se a API permitir, ou Pix a
  partir da conta da empresa. Pendente de confirmação com a Appmax.
- **Cartão:** o número nunca passa pela nossa API. O front usa o script da Appmax e manda só o
  token.
- **Cliente HTTP único:** `apps/api/src/services/appmax.ts`, com OAuth2 client_credentials e token
  em cache. As credenciais ficam em `APPMAX_CLIENT_ID`/`APPMAX_CLIENT_SECRET` (secret do Worker).
  As URLs de sandbox ou produção ficam no `wrangler.toml`.
- **Verdade do pagamento:** o status do pedido consultado na API (`GET /v1/orders/:id`). O webhook
  só avisa que algo mudou, porque não tem id de evento nem ordem garantida.
- **Colunas genéricas** (`provider_customer_id`, `provider_subscription_id`, `provider_order_id`).
  As colunas `pagarme_*` e a tabela `payment_splits` saem numa migração de contract, depois que
  nada as usar.

## Consequências

- **Impostos:** a plataforma passa a faturar o valor total e repassar depois. Validar a tributação
  com a contabilidade.
- **Aprovação de academia:** não exige mais recebedor no provedor (a CHECK `gyms_approved` foi
  afrouxada). Os dados de repasse da academia (chave Pix ou conta) entram na tarefa de cadastro.
- **Assinatura em beta:** acompanhar falhas de renovação pelos webhooks `ChargeFailed`. A conta
  fica `past_due` enquanto a Appmax tenta cobrar (até 15 tentativas em 30 dias).
- **A confirmar com a Appmax:**
  - transferência para terceiros pela API;
  - renovação por Pix;
  - taxas.

## Adendo — liquidação dos repasses (2026-12-04)

- **Fechamento:** o admin fecha o período até uma data que já acabou (`POST /admin/payouts/close`).
  Cada academia com lançamentos em aberto ganha um repasse `open`, com o total e os check-ins do
  período. Fechar de novo com a mesma data não duplica nada.
- **Lançamento atrasado** (check-in de um dia já fechado) entra no período seguinte. Os períodos de
  uma academia nunca se sobrepõem.
- **Pagamento manual por enquanto:** o admin vê a conta completa no detalhe do repasse, transfere
  por Pix ou TED e marca `paid` com o comprovante. Os lançamentos passam a `settled`. Se a
  transferência falhar, o repasse vai para `failed` com o motivo e pode ser pago depois.
- **Quando a Appmax confirmar a transferência pela API,** o "marcar pago" vira a chamada à Appmax,
  e o status `processing` fica para a espera da confirmação.
