import { clearDb, startDb, stopDb, stubFetch } from './setup';
import request from 'supertest';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { env, savedKeys } from '../src/env';
import { Connection, Setting, User } from '../src/models';
import { sendMail } from '../src/services/mail';
import { loadSettings } from '../src/services/settings';

const app = createApp();
const SECRET = 'ab'.repeat(16);
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); savedKeys.clear(); await clearDb(); });

async function person(admin: boolean) {
  const agent = request.agent(app).set('X-Puppy', '1') as any;
  await agent.post('/api/auth/signup').send({ company: 'C', name: 'Asha', email: 'a@example.com', password: 'long-enough-1', platformAdmin: true }).expect(201);
  if (admin) await User.updateOne({ email: 'a@example.com' }, { platformAdmin: true });
  return agent;
}

test('a customer who owns a workspace cannot see or change setup, or make themselves an admin', async () => {
  const agent = await person(false);
  expect((await agent.get('/api/auth/state')).body.user.platformAdmin).toBe(false);
  await agent.get('/api/setup').expect(404);
  await agent.put('/api/setup/meta').send({ META_APP_ID: '12345678', META_APP_SECRET: SECRET }).expect(404);
  await request(app).get('/api/setup').expect(404);
  expect(await Setting.countDocuments()).toBe(0);
});

test('keys are checked, stored encrypted, used at once, kept after a restart, and never sent back', async () => {
  const agent = await person(true);
  const calls = stubFetch([['/oauth/access_token', { access_token: 'app-token' }]]);
  await agent.put('/api/setup/meta').send({ META_APP_ID: ' 12345678 ', META_APP_SECRET: SECRET }).expect(200);
  expect(String(calls.mock.calls[0]![0])).toContain('client_id=12345678&');
  expect(JSON.stringify(await Setting.find({}))).not.toContain(SECRET);
  const { body } = await agent.get('/api/setup').expect(200);
  expect(body.groups.meta).toEqual({ ready: true, saved: { META_APP_ID: '12345678', META_APP_SECRET: true } });
  expect(JSON.stringify(body)).not.toContain(SECRET);
  expect((await agent.post('/api/connections/meta/start').expect(200)).body.url).toContain('client_id=12345678');
  savedKeys.clear();
  await loadSettings();
  expect(env.key('META_APP_SECRET')).toBe(SECRET);
});

test('keys that Meta refuses are not saved, and an empty secret keeps the saved one', async () => {
  const agent = await person(true);
  const fetch = stubFetch([['/oauth/access_token', { error: { code: 1 } }, 400]]);
  const bad = await agent.put('/api/setup/meta').send({ META_APP_ID: '12345678', META_APP_SECRET: SECRET }).expect(422);
  expect(bad.body.error).toContain('did not accept');
  expect(await Setting.countDocuments()).toBe(0);
  expect(env.key('META_APP_ID')).toBe('meta-app');
  fetch.mockRestore();
  const ok = stubFetch([['/oauth/access_token', { access_token: 'x' }]]);
  await agent.put('/api/setup/meta').send({ META_APP_ID: '87654321', META_APP_SECRET: '' }).expect(200);
  expect(String(ok.mock.calls[0]![0])).toContain('client_secret=meta-secret');
  await agent.put('/api/setup/meta').send({ META_APP_ID: 'my app', META_APP_SECRET: SECRET }).expect(400);
  await agent.put('/api/setup/constructor').send({}).expect(404);
});

test('Google: a refused made-up code means the client is right', async () => {
  const agent = await person(true);
  const values = { GOOGLE_CLIENT_ID: '1-a.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'g-secret', GOOGLE_ADS_DEVELOPER_TOKEN: 'A'.repeat(22) };
  for (const [error, status] of [['invalid_client', 422], ['redirect_uri_mismatch', 422], ['invalid_grant', 200]] as const) {
    const stub = stubFetch([['oauth2.googleapis.com/token', { error }, 400]]);
    await agent.put('/api/setup/google').send(values).expect(status);
    stub.mockRestore();
  }
});

test('email: a test message goes to the admin first, and a saved password is not sent to another server', async () => {
  const agent = await person(true);
  expect((await agent.get('/api/auth/state')).body.user.canEmail).toBe(true);
  const sent = sendMail as jest.Mock;
  const values = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '465', SMTP_USER: 'hello@example.com', SMTP_PASS: 'p', MAIL_FROM: 'hello@example.com' };
  sent.mockReset().mockRejectedValueOnce(Object.assign(new Error('no'), { code: 'EAUTH' })).mockResolvedValue(undefined);
  expect((await agent.put('/api/setup/email').send(values).expect(422)).body.error).toContain('password');
  expect(await Setting.countDocuments()).toBe(0);
  await agent.put('/api/setup/email').send(values).expect(200);
  expect(sent.mock.calls[1][0].to).toBe('a@example.com');
  expect(sent.mock.calls[1][1]('MAIL_FROM')).toBe('Puppy Ads AI <hello@example.com>');
  expect((await agent.get('/api/setup')).body.groups.email.saved).toMatchObject({ MAIL_FROM: 'hello@example.com', SMTP_PASS: true });
  sent.mockClear();
  await agent.put('/api/setup/email').send({ ...values, SMTP_HOST: 'other.example.com', SMTP_PASS: '' }).expect(400);
  expect(sent).not.toHaveBeenCalled();
});

test('ad creation is closed to customers until an admin opens it, and closing it stops them at once', async () => {
  const admin = await person(true);
  const customer = request.agent(app).set('X-Puppy', '1') as any;
  await customer.post('/api/auth/signup').send({ company: 'D', name: 'Ravi', email: 'r@example.com', password: 'long-enough-1' }).expect(201);
  const { tenantId } = (await User.findOne({ email: 'r@example.com' }))!;
  const meta = await Connection.create({ tenantId, network: 'meta', externalUserId: '9', status: 'connected', sealedToken: 'x', connectedAt: new Date() });
  const connectionId = String(meta._id);
  const allowed = async () => [
    (await customer.get('/api/auth/state')).body.user.canCreateAds,
    ...(await Promise.all([customer.get('/api/drafts'), customer.post('/api/drafts').send({}), customer.get('/api/publish/cities?q=x'), customer.post('/api/connections/meta/publish/start').send({ connectionId })])).map((r: any) => r.status),
  ];
  const closed = [false, 403, 403, 403, 403], opened = [true, 200, 201, 200, 200];

  expect((await admin.get('/api/setup')).body.adCreationOpen).toBe(false);
  expect((await admin.get('/api/auth/state')).body.user.canCreateAds).toBe(true);
  expect(await allowed()).toEqual(closed);
  // Customers cannot open it themselves.
  await customer.put('/api/setup/ad-creation').send({ open: true }).expect(404);
  await admin.put('/api/setup/ad-creation').send({ open: 'yes' }).expect(400);
  expect(await allowed()).toEqual(closed);

  await admin.put('/api/setup/ad-creation').send({ open: true }).expect(200);
  expect((await admin.get('/api/setup')).body.adCreationOpen).toBe(true);
  expect(await allowed()).toEqual(opened);
  // Still on after a restart.
  savedKeys.clear();
  await loadSettings();
  expect(await allowed()).toEqual(opened);
  await User.updateOne({ email: 'r@example.com' }, { role: 'viewer' });
  expect(await allowed()).toEqual(closed);
  await User.updateOne({ email: 'r@example.com' }, { role: 'owner' });

  // A sign-in at Meta that was already under way does not get through after it is closed.
  const { url } = (await customer.post('/api/connections/meta/publish/start').send({ connectionId })).body;
  await admin.put('/api/setup/ad-creation').send({ open: false }).expect(200);
  expect(await allowed()).toEqual(closed);
  const back = await customer.get(`/api/oauth/meta/callback?code=abc&state=${new URL(url).searchParams.get('state')}`).expect(303);
  expect(back.headers.location).toMatch(/problem=expired/);
  expect((await admin.get('/api/drafts')).status).toBe(200);
});
