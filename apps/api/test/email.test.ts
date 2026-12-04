import { EmailKindSchema } from '@assinatura-academia/contracts';
import { describe, expect, it } from 'vitest';
import type { OutgoingEmail } from '../src/services/email';
import { resendSender } from '../src/services/email';
import { renderEmail } from '../src/services/emailTemplates';

const ctx = (data: Record<string, unknown> = {}) => ({
  name: 'Maria',
  webUrl: 'https://site.test',
  data,
});

describe('modelos de e-mail', () => {
  it.each(EmailKindSchema.options)('%s: assunto, html e texto sem buracos', (kind) => {
    const r = renderEmail(
      kind,
      ctx({
        gymId: 'g1',
        gymName: 'Iron Gym',
        amountCents: 12990,
        paymentKind: 'subscription_charge',
        reason: 'Documentação incompleta',
      }),
    );
    expect(r.subject.length).toBeGreaterThan(5);
    for (const part of [r.subject, r.html, r.text]) {
      expect(part).not.toMatch(/undefined|NaN|null|\[object/);
    }
    expect(r.html).toContain('Olá, Maria!');
    expect(r.text).toContain('Olá, Maria!');
  });

  it('valores em reais e motivo da recusa aparecem', () => {
    expect(
      renderEmail(
        'payment_confirmed',
        ctx({ amountCents: 12990, paymentKind: 'checkin_pack' }),
      ).text.replace(/ /g, ' '), // a moeda pt-BR usa espaço não separável
    ).toContain('R$ 129,90');
    expect(
      renderEmail('gym_rejected', ctx({ gymName: 'X', reason: 'CNPJ inválido' })).text,
    ).toContain('Motivo: CNPJ inválido');
  });

  it('escapa HTML vindo de dados (nome da academia, motivo)', () => {
    const r = renderEmail(
      'gym_rejected',
      ctx({ gymName: '<script>x</script>', reason: '"><img src=x>' }),
    );
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toContain('<img');
    expect(r.html).toContain('&#60;script&#62;');
  });
});

describe('envio pelo Resend', () => {
  const email: OutgoingEmail = {
    idempotencyKey: 'abc',
    from: 'A <a@resend.dev>',
    to: 'b@exemplo.com',
    subject: 's',
    html: '<p>h</p>',
    text: 't',
  };
  const fake = (status: number, body: unknown) => {
    const calls: Request[] = [];
    const impl: typeof fetch = async (input, init) => {
      calls.push(new Request(input, init));
      return new Response(JSON.stringify(body), { status });
    };
    return { calls, impl };
  };

  it('manda chave, idempotência e destinatário; devolve o id', async () => {
    const { calls, impl } = fake(200, { id: 're_123' });
    expect(await resendSender('key', impl)(email)).toEqual({ ok: true, providerId: 're_123' });
    const req = calls[0];
    expect(req?.headers.get('authorization')).toBe('Bearer key');
    expect(req?.headers.get('idempotency-key')).toBe('abc');
    expect(await req?.json()).toMatchObject({ to: ['b@exemplo.com'], subject: 's' });
  });

  it('429 e 5xx tentam de novo; 4xx não', async () => {
    expect(await resendSender('k', fake(429, {}).impl)(email)).toMatchObject({
      ok: false,
      retry: true,
    });
    expect(await resendSender('k', fake(503, {}).impl)(email)).toMatchObject({
      ok: false,
      retry: true,
    });
    expect(await resendSender('k', fake(403, { name: 'validation_error' }).impl)(email)).toEqual({
      ok: false,
      retry: false,
      error: 'http_403_validation_error',
    });
  });

  it('falha de rede tenta de novo', async () => {
    const impl: typeof fetch = async () => {
      throw new TypeError('network');
    };
    expect(await resendSender('k', impl)(email)).toEqual({
      ok: false,
      retry: true,
      error: 'network_error',
    });
  });
});
