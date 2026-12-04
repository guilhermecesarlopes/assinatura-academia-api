import type { EmailKind } from '@assinatura-academia/contracts';

// Textos dos e-mails transacionais (pt-BR). HTML simples com estilo inline (clientes de e-mail
// ignoram CSS externo) e versão em texto puro. Todo dado variável passa por esc().

export type RenderedEmail = { subject: string; html: string; text: string };

export type EmailContext = {
  name: string; // primeiro nome do destinatário
  webUrl: string; // endereço do site (links)
  data: Record<string, unknown>;
};

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (cents: unknown) => {
  const n = num(cents);
  return n === null ? '' : BRL.format(n / 100);
};

const PAYMENT_KIND: Record<string, string> = {
  subscription_charge: 'da sua assinatura',
  checkin_pack: 'do seu pacote de check-ins avulsos',
};

type Block = { p: string[]; cta?: { label: string; url: string } };

function layout(subject: string, ctx: EmailContext, block: Block): RenderedEmail {
  const paragraphs = [`Olá, ${ctx.name}!`, ...block.p];
  const htmlParas = paragraphs
    .map((p) => `<p style="margin:0 0 16px;line-height:1.5">${esc(p)}</p>`)
    .join('');
  const button = block.cta
    ? `<p style="margin:24px 0"><a href="${esc(block.cta.url)}" style="background:#2563eb;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${esc(block.cta.label)}</a></p>`
    : '';
  const html = `<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a"><div style="max-width:560px;margin:0 auto;padding:32px 16px"><div style="background:#fff;border-radius:12px;padding:32px"><p style="margin:0 0 24px;font-weight:700;font-size:18px">Assinatura Academia</p>${htmlParas}${button}<p style="margin:32px 0 0;font-size:12px;color:#64748b">Este é um e-mail automático sobre a sua conta. Não é preciso responder.</p></div></div></body></html>`;
  const text = [
    ...paragraphs,
    ...(block.cta ? [`${block.cta.label}: ${block.cta.url}`] : []),
    '',
    'Este é um e-mail automático sobre a sua conta.',
  ].join('\n\n');
  return { subject, html, text };
}

export function renderEmail(kind: EmailKind, ctx: EmailContext): RenderedEmail {
  const d = ctx.data;
  const gymName = str(d['gymName'], 'sua academia');
  const conta = `${ctx.webUrl}/conta`;
  switch (kind) {
    case 'welcome':
      return layout('Bem-vindo à Assinatura Academia', ctx, {
        p: [
          'Sua conta foi criada. Com um plano Bronze, Prata ou Ouro você treina em várias academias parceiras e faz o check-in pelo app.',
          'Se não foi você que criou esta conta, ignore este e-mail.',
        ],
        cta: { label: 'Ver os planos', url: ctx.webUrl },
      });
    case 'gym_registered':
      return layout(`Recebemos o cadastro da ${gymName}`, ctx, {
        p: [
          `O cadastro da ${gymName} chegou e está em análise. A gente confere os dados e avisa por aqui assim que terminar.`,
        ],
        cta: { label: 'Acompanhar', url: conta },
      });
    case 'gym_approved':
      return layout(`${gymName} aprovada na plataforma`, ctx, {
        p: [
          `Boa notícia: a ${gymName} foi aprovada e já aparece para os atletas no app.`,
          'No painel você configura a capacidade por horário, cadastra a equipe da recepção e acompanha o extrato.',
        ],
        cta: { label: 'Abrir o painel', url: `${ctx.webUrl}/academia/${str(d['gymId'])}` },
      });
    case 'gym_rejected': {
      const reason = str(d['reason']);
      return layout(`Cadastro da ${gymName} não aprovado`, ctx, {
        p: [
          `Analisamos o cadastro da ${gymName} e, por enquanto, ele não foi aprovado.`,
          ...(reason ? [`Motivo: ${reason}`] : []),
          'Se quiser conversar sobre isso, responda pelo suporte.',
        ],
      });
    }
    case 'payment_confirmed':
      return layout('Pagamento confirmado', ctx, {
        p: [
          `Recebemos o pagamento ${PAYMENT_KIND[str(d['paymentKind'])] ?? ''} no valor de ${money(d['amountCents'])}.`.replace(
            '  ',
            ' ',
          ),
          'Obrigado! Bons treinos.',
        ],
        cta: { label: 'Ver minha conta', url: conta },
      });
    case 'payment_failed':
      return layout('Não conseguimos processar seu pagamento', ctx, {
        p: [
          `O pagamento ${PAYMENT_KIND[str(d['paymentKind'])] ?? ''} de ${money(d['amountCents'])} não foi aprovado.`.replace(
            '  ',
            ' ',
          ),
          'Nenhum valor foi cobrado. Você pode tentar de novo com outro cartão ou por Pix.',
        ],
        cta: { label: 'Tentar de novo', url: conta },
      });
    case 'subscription_past_due':
      return layout('Pagamento da assinatura pendente', ctx, {
        p: [
          'Não conseguimos cobrar a renovação da sua assinatura. Enquanto o pagamento estiver pendente, o check-in pelo plano fica pausado.',
          'Atualize o cartão para voltar a treinar normalmente.',
        ],
        cta: { label: 'Atualizar pagamento', url: conta },
      });
  }
}
