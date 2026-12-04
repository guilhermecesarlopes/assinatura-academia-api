import { EmailKindSchema } from '@assinatura-academia/contracts';
import type { Db } from '@assinatura-academia/db';
import { sql } from '@assinatura-academia/db';
import type { Bindings } from '../env';
import { log } from './log';
import { renderEmail } from './emailTemplates';

// Envio da fila email_outbox (chamado pelo cron). O e-mail do destinatário é lido de users na
// hora e nunca vai para log; o log só tem o tipo, o id da fila e o resultado.

const BATCH = 20;
const MAX_ATTEMPTS = 5;
// Pedido parado há mais que isso (ex.: chave configurada só dias depois) não é mais enviado.
const STALE_AFTER = sql`interval '3 days'`;

export type OutgoingEmail = {
  idempotencyKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
};

export type SendResult =
  { ok: true; providerId: string } | { ok: false; retry: boolean; error: string };

export type EmailSender = (email: OutgoingEmail) => Promise<SendResult>;

// Resend (https://resend.com/docs/api-reference/emails/send-email).
export const resendSender =
  (apiKey: string, fetchImpl: typeof fetch = fetch): EmailSender =>
  async (email) => {
    let res: Response;
    try {
      res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'idempotency-key': email.idempotencyKey,
        },
        body: JSON.stringify({
          from: email.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
        }),
      });
    } catch {
      return { ok: false, retry: true, error: 'network_error' };
    }
    const body: unknown = await res.json().catch(() => null);
    if (res.ok && typeof body === 'object' && body !== null && 'id' in body) {
      return { ok: true, providerId: String(body.id) };
    }
    // 429 e 5xx: tenta de novo depois. Outros 4xx: erro de configuração/dado, não adianta repetir.
    const retry = res.status === 429 || res.status >= 500;
    const name =
      typeof body === 'object' && body !== null && 'name' in body ? String(body.name) : '';
    return { ok: false, retry, error: `http_${res.status}${name ? `_${name}` : ''}` };
  };

const firstName = (name: string) => name.trim().split(/\s+/)[0] || 'tudo bem';

export async function sendPendingEmails(
  db: Db,
  env: Pick<Bindings, 'EMAIL_FROM' | 'EMAIL_TEST_RECIPIENT' | 'ALLOWED_ORIGIN'>,
  sender: EmailSender | null,
  now: Date,
): Promise<{ sent: number; failed: number; skipped: number }> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const result = { sent: 0, failed: 0, skipped: 0 };

  // Antigos demais ou sem como enviar: marca como pulados (não acumulam para depois).
  const skipped = await db.execute(sql`
    UPDATE email_outbox SET status = 'skipped', last_error = 'stale', updated_at = ${at}
    WHERE status = 'pending' AND created_at < ${at} - ${STALE_AFTER}
    RETURNING id`);
  result.skipped += skipped.rows.length;
  if (!sender) {
    const none = await db.execute(sql`
      UPDATE email_outbox SET status = 'skipped', last_error = 'not_configured', updated_at = ${at}
      WHERE status = 'pending' RETURNING id`);
    result.skipped += none.rows.length;
    if (none.rows.length > 0) log('warn', 'email.not_configured', { skipped: none.rows.length });
    return result;
  }

  // Reserva o lote num comando só (SKIP LOCKED): duas execuções do cron não pegam o mesmo e-mail.
  const claimed = await db.execute(sql`
    UPDATE email_outbox o SET attempts = o.attempts + 1,
      next_attempt_at = ${at} + make_interval(mins => power(2, o.attempts + 1)::int),
      updated_at = ${at}
    FROM users u
    WHERE o.id IN (
      SELECT id FROM email_outbox
      WHERE status = 'pending' AND next_attempt_at <= ${at}
      ORDER BY next_attempt_at LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    ) AND u.id = o.user_id
    RETURNING o.id, o.kind, o.data, o.attempts, u.email, u.name, u.status AS user_status`);

  for (const row of claimed.rows) {
    const id = String(row['id']);
    const kind = EmailKindSchema.parse(row['kind']);
    const attempts = Number(row['attempts']);
    const finish = async (
      status: 'sent' | 'failed' | 'skipped',
      extra: { providerId?: string; error?: string },
    ) => {
      await db.execute(sql`
        UPDATE email_outbox SET status = ${status}::email_status,
          sent_at = ${status === 'sent' ? at : null}, provider_id = ${extra.providerId ?? null},
          last_error = ${extra.error ?? null}, updated_at = ${at}
        WHERE id = ${id}::uuid`);
    };

    // Conta excluída (LGPD, anonimizada): não envia nada.
    if (row['user_status'] === 'deleted') {
      await finish('skipped', { error: 'user_deleted' });
      result.skipped += 1;
      continue;
    }
    const data =
      typeof row['data'] === 'object' && row['data'] !== null
        ? Object.fromEntries(Object.entries(row['data']))
        : {};
    const rendered = renderEmail(kind, {
      name: firstName(String(row['name'] ?? '')),
      webUrl: env.ALLOWED_ORIGIN,
      data,
    });
    const realTo = String(row['email']);
    // Sem domínio próprio, o Resend só entrega para o dono da conta: tudo vai para ele, com o
    // destinatário original no assunto (só em dev/staging).
    const testTo = env.EMAIL_TEST_RECIPIENT;
    const res = await sender({
      idempotencyKey: id,
      from: env.EMAIL_FROM,
      to: testTo ?? realTo,
      subject: testTo ? `[teste → ${realTo}] ${rendered.subject}` : rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });

    if (res.ok) {
      await finish('sent', { providerId: res.providerId });
      result.sent += 1;
      log('info', 'email.sent', { kind, outboxId: id });
    } else if (res.retry && attempts < MAX_ATTEMPTS) {
      await db.execute(
        sql`UPDATE email_outbox SET last_error = ${res.error} WHERE id = ${id}::uuid`,
      );
      log('warn', 'email.retry', { kind, outboxId: id, error: res.error, attempts });
    } else {
      await finish('failed', { error: res.error });
      result.failed += 1;
      log('error', 'email.failed', { kind, outboxId: id, error: res.error });
    }
  }
  return result;
}
