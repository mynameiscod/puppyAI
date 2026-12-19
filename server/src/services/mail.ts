import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../env';

export interface Mail { to: string; subject: string; intro: string; button: string; link: string; note: string }

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const mailReady = () => !!(env.key('SMTP_HOST') && env.key('MAIL_FROM'));

let transport: Transporter | undefined;
function getTransport(): Transporter {
  const host = env.key('SMTP_HOST');
  const port = Number(env.key('SMTP_PORT') || 465);
  const local = ['localhost', '127.0.0.1'].includes(host);
  return (transport ??= nodemailer.createTransport({
    host, port, secure: port === 465,
    // Without this, a server that does not offer encryption would receive the password in plain text.
    requireTLS: port !== 465 && !local, ignoreTLS: local && port !== 465,
    ...(env.key('SMTP_USER') ? { auth: { user: env.key('SMTP_USER'), pass: env.key('SMTP_PASS') } } : {}),
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  }));
}

export async function sendMail(m: Mail): Promise<void> {
  if (!mailReady()) {
    // The link signs someone in, so it is only ever printed on a developer's own machine.
    if (env.production) throw new Error('Email is not set up: SMTP_HOST and MAIL_FROM are missing.');
    console.log(`\n[email] ${m.subject}\n        ${m.link}\n`);
    return;
  }
  await getTransport().sendMail({
    from: env.key('MAIL_FROM'), to: { name: '', address: m.to }, subject: m.subject,
    text: `${m.intro}\n\n${m.button}: ${m.link}\n\n${m.note}`,
    html: `<!doctype html><html><body style="margin:0;background:#f3f6f4;padding:32px 16px;font-family:Arial,sans-serif;color:#15231f">
<table role="presentation" width="100%" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px"><tr><td style="padding:32px">
<p style="margin:0 0 24px;font-size:18px;font-weight:bold;color:#0d4f43">Puppy Ads AI</p>
<p style="margin:0 0 24px;font-size:16px;line-height:1.5">${escape(m.intro)}</p>
<p style="margin:0 0 24px"><a href="${escape(m.link)}" style="display:inline-block;background:#0d4f43;color:#ffffff;padding:14px 22px;border-radius:10px;text-decoration:none;font-weight:bold">${escape(m.button)}</a></p>
<p style="margin:0;font-size:14px;line-height:1.5;color:#586862">${escape(m.note)}</p>
</td></tr></table></body></html>`,
  });
}
