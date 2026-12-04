import type { ReportQuery } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { sql } from '@assinatura-academia/db';
import { brl, toCsv } from './csv';
import { PLATFORM_TIMEZONE } from './payoutRules';

// Relatórios financeiros do admin. Sem dependência de HTTP. Sem dados pessoais de atletas:
// pagamentos aparecem pelo id; academias (pessoa jurídica) pelo nome e CNPJ.

const MAX_ROWS = 50_000;
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number => Number(v ?? 0);

// Receita: pagamentos confirmados (e os estornados depois) com data de pagamento no período.
export async function revenueCsv(db: Db, q: ReportQuery): Promise<string> {
  const res = await db.execute(sql`
    SELECT to_char(p.paid_at AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM-DD HH24:MI') AS paid_at,
      p.id, p.kind, p.method, p.status, p.amount_cents, p.provider_order_id,
      coalesce(pl.name, c.name) AS item, p.pack_quantity
    FROM payments p
    LEFT JOIN subscriptions s ON s.id = p.subscription_id
    LEFT JOIN plans pl ON pl.id = s.plan_id
    LEFT JOIN categories c ON c.id = p.pack_category_id
    WHERE p.status IN ('paid', 'refunded')
      AND (p.paid_at AT TIME ZONE ${PLATFORM_TIMEZONE})::date BETWEEN ${q.from}::date AND ${q.to}::date
    ORDER BY p.paid_at, p.id
    LIMIT ${MAX_ROWS}`);
  return toCsv(
    [
      'data_pagamento',
      'pagamento_id',
      'tipo',
      'item',
      'quantidade',
      'metodo',
      'status',
      'valor_brl',
      'pedido_appmax',
    ],
    res.rows.map((r) => [
      str(r.paid_at),
      str(r.id),
      r.kind === 'subscription_charge' ? 'assinatura' : 'pacote_avulso',
      str(r.item),
      r.pack_quantity === null ? null : num(r.pack_quantity),
      r.method === 'credit_card' ? 'cartao' : str(r.method),
      r.status === 'paid' ? 'pago' : 'estornado',
      brl(num(r.amount_cents)),
      str(r.provider_order_id),
    ]),
  );
}

// Repasses: um lançamento por check-in confirmado no período, com o repasse em que entrou.
export async function payoutEntriesCsv(db: Db, q: ReportQuery): Promise<string> {
  const res = await db.execute(sql`
    SELECT c.local_date::text AS local_date, g.name AS gym, g.cnpj, cat.name AS category,
      e.amount_cents, e.status, e.payout_id, po.status AS payout_status,
      to_char(po.paid_at AT TIME ZONE ${PLATFORM_TIMEZONE}, 'YYYY-MM-DD') AS paid_at, po.reference
    FROM payout_entries e
    JOIN checkins c ON c.id = e.checkin_id
    JOIN gyms g ON g.id = e.gym_id
    JOIN categories cat ON cat.id = g.category_id
    LEFT JOIN payouts po ON po.id = e.payout_id
    WHERE c.local_date BETWEEN ${q.from}::date AND ${q.to}::date
    ORDER BY c.local_date, g.name, e.id
    LIMIT ${MAX_ROWS}`);
  const ENTRY = { accrued: 'a_pagar', settled: 'pago', reversed: 'estornado' } as const;
  return toCsv(
    [
      'data_checkin',
      'academia',
      'cnpj',
      'categoria',
      'valor_brl',
      'status_lancamento',
      'repasse_id',
      'status_repasse',
      'data_pagamento',
      'comprovante',
    ],
    res.rows.map((r) => [
      str(r.local_date),
      str(r.gym),
      str(r.cnpj),
      str(r.category),
      brl(num(r.amount_cents)),
      r.status === 'accrued' || r.status === 'settled' || r.status === 'reversed'
        ? ENTRY[r.status]
        : str(r.status),
      str(r.payout_id),
      str(r.payout_status),
      str(r.paid_at),
      str(r.reference),
    ]),
  );
}
