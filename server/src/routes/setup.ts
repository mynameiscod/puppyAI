import { Router } from 'express';
import type { SetupDto, SetupGroup } from '@puppy/shared';
import { env, missingKeys, redirectUri } from '../env';
import { AD_CREATION_OPEN, adCreationOpen, requirePlatformAdmin } from '../middleware/auth';
import { logActivity } from '../models';
import { ProviderError, request } from '../providers';
import Anthropic from '@anthropic-ai/sdk';
import { client, IDEA_MODEL } from '../services/ideas';
import { mailReady, resetMail, sendMail } from '../services/mail';
import { saveSettings } from '../services/settings';
import { speech, SpeechError } from '../services/speech';

/** Keys for the whole installation, entered by the person who runs it. Customers never reach this. */
export const setup = Router();

type Lookup = (name: string) => string;
interface Field { label: string; secret?: boolean; shape?: RegExp; hint?: string }
interface Group { name: string; fields: Record<string, Field>; ready: () => boolean; check: (key: Lookup, to: string) => Promise<void> }

/** The message is written for the person filling in the form. */
class NotAccepted extends Error {}

const GROUPS: Record<SetupGroup, Group> = {
  meta: {
    name: 'Meta sign-in',
    fields: {
      META_APP_ID: { label: 'App ID', shape: /^\d{5,25}$/, hint: 'It is made of numbers only.' },
      META_APP_SECRET: { label: 'App secret', secret: true, shape: /^[0-9a-f]{32}$/i, hint: 'It has 32 letters and numbers. Click Show beside it on Meta first, so you do not copy the dots.' },
    },
    ready: () => !missingKeys('meta').length,
    async check(key) {
      const query = new URLSearchParams({ client_id: key('META_APP_ID'), client_secret: key('META_APP_SECRET'), grant_type: 'client_credentials' });
      const { body } = await request('Meta', `https://graph.facebook.com/${env.metaVersion}/oauth/access_token?${query}`);
      if (!body?.access_token) throw new NotAccepted('Meta did not accept these. Check that the App ID and App secret are from the same app, and copy both again.');
    },
  },
  google: {
    name: 'Google sign-in',
    fields: {
      GOOGLE_CLIENT_ID: { label: 'Client ID', shape: /^[\w-]+\.apps\.googleusercontent\.com$/, hint: 'It ends with .apps.googleusercontent.com.' },
      GOOGLE_CLIENT_SECRET: { label: 'Client secret', secret: true },
      GOOGLE_ADS_DEVELOPER_TOKEN: { label: 'Developer token', secret: true, shape: /^[\w-]{15,60}$/, hint: 'It is about 22 letters and numbers, from the API Center in Google Ads.' },
    },
    ready: () => !missingKeys('google').length,
    async check(key) {
      // A made-up sign-in code: Google checks the client first, so "bad code" means the client itself is right.
      const { body } = await request('Google', 'https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({ client_id: key('GOOGLE_CLIENT_ID'), client_secret: key('GOOGLE_CLIENT_SECRET'), grant_type: 'authorization_code', code: 'setup-check', redirect_uri: redirectUri('google') }),
      });
      if (body?.error === 'redirect_uri_mismatch') throw new NotAccepted('The ID and secret are right, but the return address is not saved in Google yet. Copy it from the steps above and add it there.');
      if (body?.error !== 'invalid_grant') throw new NotAccepted('Google did not accept these. Check that the Client ID and Client secret are from the same client, and copy both again.');
    },
  },
  email: {
    name: 'Email',
    fields: {
      SMTP_HOST: { label: 'Mail server', shape: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i, hint: 'It looks like smtp.example.com.' },
      SMTP_PORT: { label: 'Port', shape: /^(465|587)$/, hint: 'Use 465 or 587.' },
      SMTP_USER: { label: 'User name' },
      SMTP_PASS: { label: 'Password', secret: true },
      MAIL_FROM: { label: 'Sender address', shape: /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/, hint: 'It looks like hello@example.com.' },
    },
    ready: mailReady,
    async check(key, to) {
      try {
        await sendMail({
          to, subject: 'Puppy Ads AI can send email', intro: 'This is a test. Email is set up, and Puppy can now send password and confirmation links.',
          button: 'Open Puppy', link: env.appUrl, note: 'You received this because you saved the email settings in Puppy.',
        }, (name) => (name === 'MAIL_FROM' ? sender(key(name)) : key(name)));
      } catch (e: any) {
        console.error(`[setup] test email failed: ${e?.code ?? 'unknown'} ${e?.responseCode ?? ''}`);
        if (e?.code === 'EAUTH') throw new NotAccepted('The email service did not accept the user name or password. Some services, such as Gmail, need an app password instead of your normal one.');
        if (e?.code === 'EENVELOPE') throw new NotAccepted('The email service refused the sender address or your own address. Check that this mailbox or domain is verified there.');
        throw new NotAccepted('Puppy could not send a test email with this mail server. Check the server name and port, then try again.');
      }
    },
  },
  research: {
    name: 'Competitor search',
    fields: { SEARCHAPI_KEY: { label: 'SearchAPI.io key', secret: true, shape: /^[\w-]{16,100}$/, hint: 'Copy it from your SearchAPI.io dashboard.' } },
    ready: () => !!env.key('SEARCHAPI_KEY'),
    async check(key) {
      // One small search, which uses one of the plan's searches.
      const { status } = await request('SearchAPI.io', `https://www.searchapi.io/api/v1/search?${new URLSearchParams({ engine: 'meta_ad_library_page_search', q: 'coding course', country: 'IN' })}`,
        { headers: { Authorization: `Bearer ${key('SEARCHAPI_KEY')}` } }, 100_000);
      if (status === 401 || status === 403) throw new NotAccepted('SearchAPI.io did not accept this key. Copy it again from your SearchAPI.io dashboard.');
      if (status === 429) throw new NotAccepted('The key works, but its searches for this hour are used up. Try saving again in an hour.');
      if (status >= 400) throw new NotAccepted('SearchAPI.io did not answer as expected. Try again in a minute.');
    },
  },
  ai: {
    name: 'AI ad ideas',
    fields: { ANTHROPIC_API_KEY: { label: 'Anthropic API key', secret: true, shape: /^sk-ant-[\w-]{20,200}$/, hint: 'It starts with sk-ant-. Copy it again from the Anthropic Console.' } },
    ready: () => !!env.key('ANTHROPIC_API_KEY'),
    async check(key) {
      // Reading a model's details is free, and fails the same way a real request would for a wrong key.
      try {
        await client(key('ANTHROPIC_API_KEY')).models.retrieve(IDEA_MODEL);
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new NotAccepted('Anthropic did not accept this key. Copy it again from the Anthropic Console.');
        if (e instanceof Anthropic.NotFoundError) throw new NotAccepted('The key works, but this Anthropic account cannot use Claude Opus 5.5 yet. Check the account in the Anthropic Console.');
        if (e instanceof Anthropic.APIError && e.status === 429) throw new NotAccepted('The key works, but Anthropic is busy for it right now. Try saving again in a minute.');
        throw new NotAccepted('Puppy could not reach Anthropic to check the key. Try again in a minute.');
      }
    },
  },
  speech: {
    name: 'Call analysis',
    fields: { SARVAM_API_KEY: { label: 'Sarvam API key', secret: true, shape: /^[\w-]{16,200}$/, hint: 'Copy it again from the Sarvam dashboard, under API keys.' } },
    ready: () => !!env.key('SARVAM_API_KEY'),
    async check(key) {
      // One second of silence turned into text: a fraction of a paisa.
      try {
        await speech.check(key('SARVAM_API_KEY'));
      } catch (e) {
        if (e instanceof SpeechError) throw new NotAccepted(/accept/.test(e.message) ? 'Sarvam did not accept this key. Copy it again from the Sarvam dashboard.' : e.message.replace(/ Puppy tries again later\./, ' Try saving again in a minute.'));
        throw e;
      }
    },
  },
};

/** The page works with a plain address. Emails carry the product name in front of it. */
const sender = (address: string) => `Puppy Ads AI <${address}>`;
const plain = (name: string, value: string) => (name === 'MAIL_FROM' ? /<([^>]+)>/.exec(value)?.[1] ?? value : value);

setup.get('/', requirePlatformAdmin, (_req, res) => {
  const groups = Object.fromEntries(Object.entries(GROUPS).map(([id, g]) => [id, {
    ready: g.ready(),
    saved: Object.fromEntries(Object.entries(g.fields).filter(([name]) => env.key(name)).map(([name, f]) => [name, f.secret ? true : plain(name, env.key(name))])),
  }])) as SetupDto['groups'];
  const dto: SetupDto = { groups, redirect: { meta: redirectUri('meta'), google: redirectUri('google') }, appUrl: env.appUrl, adCreationOpen: adCreationOpen() };
  res.json(dto);
});

setup.put('/ad-creation', requirePlatformAdmin, async (req, res) => {
  const { open } = req.body ?? {};
  if (typeof open !== 'boolean') return void res.status(400).json({ error: 'Choose on or off.' });
  const { name, tenantId } = req.session!;
  await saveSettings({ [AD_CREATION_OPEN]: open ? 'on' : 'off' });
  await logActivity(tenantId, name, open ? 'Opened ad creation to all company owners' : 'Closed ad creation to everyone except Puppy admins');
  res.json({ adCreationOpen: open });
});

setup.put('/:group', requirePlatformAdmin, async (req, res) => {
  if (!Object.hasOwn(GROUPS, req.params.group!)) return void res.status(404).json({ error: 'Not found.' });
  const group = GROUPS[req.params.group as SetupGroup];
  const { name: actor, email, tenantId } = req.session!;
  const values: Record<string, string> = {};
  for (const [name, f] of Object.entries(group.fields)) {
    const raw = req.body?.[name];
    const value = typeof raw === 'string' ? raw.trim() : '';
    // A saved secret is never shown, so an empty box means "keep it".
    if (!value && f.secret && env.key(name)) continue;
    if (!value) return void res.status(400).json({ error: `Fill in the ${f.label}.` });
    if (value.length > 500 || /[\x00-\x1f\x7f]/.test(value) || (f.shape && !f.shape.test(value))) {
      return void res.status(400).json({ error: `The ${f.label} does not look right. ${f.hint ?? 'Copy it again.'}` });
    }
    values[name] = value;
  }
  // A saved password must not be sent to a different mail server than the one it was entered for.
  if (req.params.group === 'email' && !values.SMTP_PASS && (['SMTP_HOST', 'SMTP_USER'] as const).some((k) => values[k] !== env.key(k))) {
    return void res.status(400).json({ error: 'Enter the password again, because the mail server or user name changed.' });
  }
  try {
    await group.check((name) => values[name] ?? plain(name, env.key(name)), email);
  } catch (e) {
    if (e instanceof NotAccepted) return void res.status(422).json({ error: e.message });
    if (e instanceof ProviderError) return void res.status(502).json({ error: `${e.message} Nothing was saved. Try again in a minute.` });
    throw e;
  }
  await saveSettings(values.MAIL_FROM ? { ...values, MAIL_FROM: sender(values.MAIL_FROM) } : values);
  resetMail();
  await logActivity(tenantId, actor, `Updated the setup of ${group.name}`);
  res.json({ ok: true });
});
