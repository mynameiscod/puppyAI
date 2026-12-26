import { clearDb, startDb, stopDb, stubFetch } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: () => true }));
import { createApp } from '../src/app';
import { queueSync } from '../src/jobs/queue';
import { Account, AdMetric, Connection, Creative, Metric, OAuthState, Tenant, User } from '../src/models';
import { signIn } from '../src/middleware/auth';
import { seal } from '../src/services/crypto';
import { tokenContext } from '../src/services/sync';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); (queueSync as jest.Mock).mockClear(); await clearDb(); });

const owner = { company: 'CB', name: 'Asha', email: 'a@example.com', password: 'long-enough-1' };
async function setup() {
  const agent = request.agent(app).set('X-Puppy', '1') as any;
  await agent.post('/api/auth/signup').send(owner).expect(201);
  return agent;
}
/** A signed-in user of any tenant and role, without going through sign-up. */
async function userOf(role: 'owner' | 'viewer', tenantId = new Types.ObjectId()) {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  const agent = request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
  return { agent, tenantId };
}
const metaRoutes = (): [string, unknown, number?][] => [
  ['/oauth/access_token', { access_token: 'SECRET-TOKEN', expires_in: 5_000_000 }],
  ['/me/permissions', { data: [{ permission: 'ads_read', status: 'granted' }] }],
  ['/me/adaccounts', { data: [
    { account_id: '11', name: 'Main', currency: 'INR', timezone_name: 'Asia/Kolkata', account_status: 1 },
    { account_id: '22', name: 'Old', currency: 'USD', timezone_name: 'America/New_York', account_status: 3 },
  ] }],
  ['/me?', { id: '900', name: 'Asha' }],
];
async function startMeta(agent: any) {
  const { body } = await agent.post('/api/connections/meta/start').expect(200);
  return new URL(body.url);
}
async function connectMeta(agent: any) {
  stubFetch(metaRoutes());
  const state = (await startMeta(agent)).searchParams.get('state');
  const res = await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`).expect(303);
  return { id: /connections\/(\w+)\/accounts/.exec(res.headers.location)![1]!, state };
}

const signup = (over: Record<string, unknown>) => request(app).post('/api/auth/signup').set('X-Puppy', '1').send({ ...owner, ...over });

test('each sign-up is the owner of a separate, empty workspace', async () => {
  const first = await setup();
  await first.post('/api/demo').expect(201);
  const second = request.agent(app).set('X-Puppy', '1') as any;
  await second.post('/api/auth/signup').send({ ...owner, company: 'Other', email: 'b@example.com' }).expect(201);
  expect((await second.get('/api/auth/state')).body.user).toMatchObject({ role: 'owner', tenantName: 'Other' });
  expect((await second.get('/api/connections')).body).toEqual([]);
  expect((await second.get('/api/activity')).body).toEqual([]);
  expect((await first.get('/api/connections')).body).toHaveLength(2);
});

test('one email gets one account, whatever its capitals or timing', async () => {
  const codes = (await Promise.all([signup({}), signup({})])).map((r) => r.status).sort();
  expect(codes).toEqual([201, 409]);
  await signup({ email: 'A@Example.com' }).expect(409);
  expect([await User.countDocuments(), await Tenant.countDocuments()]).toEqual([1, 1]);
  const login = await request(app).post('/api/auth/login').set('X-Puppy', '1').send({ email: 'A@example.com', password: owner.password });
  expect(login.status).toBe(200);
});

test('sign-up explains what is wrong and ignores attempts to set a role or workspace', async () => {
  expect((await signup({ password: 'short' }).expect(400)).body.error).toMatch(/10 characters/);
  expect((await signup({ email: 'nope' }).expect(400)).body.error).toMatch(/email/);
  await signup({ email: { $ne: null } }).expect(400);
  expect(await Tenant.countDocuments()).toBe(0);
  const victim = new Types.ObjectId();
  await signup({ role: 'viewer', tenantId: String(victim) }).expect(201);
  const user = (await User.findOne())!;
  expect([user.role, user.tenantId.equals(victim)]).toEqual(['owner', false]);
});

test('rejects signed-out, viewer and cross-site requests', async () => {
  await request(app).get('/api/connections').expect(401);
  const { agent } = await userOf('viewer');
  await agent.get('/api/connections').expect(200);
  await agent.post('/api/connections/meta/start').expect(403);
  await request(app).post('/api/auth/login').send({ email: 'a@example.com', password: 'x' }).expect(403);
});

test('asks Meta for read access only', async () => {
  const url = await startMeta(await setup());
  expect(url.searchParams.get('scope')).toBe('ads_read');
  expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:5180/api/oauth/meta/callback');
});

test('connects, encrypts the token, and saves only accounts Meta listed', async () => {
  const agent = await setup();
  const { id } = await connectMeta(agent);
  const stored = await Connection.findById(id).select('+sealedToken');
  expect(JSON.stringify(stored)).not.toContain('SECRET-TOKEN');

  const { body } = await agent.get(`/api/connections/${id}/available`).expect(200);
  expect(body.accounts.map((a: any) => [a.name, a.health])).toEqual([['Main', 'active'], ['Old', 'problem']]);
  await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['999'] }).expect(400);
  await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11', '999'] }).expect(200);
  expect((await Account.find()).map((a) => a.externalId)).toEqual(['11']);
  expect(queueSync).toHaveBeenCalledTimes(1);
  expect(JSON.stringify((await agent.get('/api/connections')).body)).not.toMatch(/sealedToken|SECRET/);
});

test('one ad account connects without asking anything, and signing in again goes to the dashboard', async () => {
  const agent = await setup();
  await agent.post('/api/demo').expect(201);
  stubFetch([['/me/adaccounts', { data: [{ account_id: '11', name: 'Main', currency: 'INR', timezone_name: 'Asia/Kolkata', account_status: 1 }] }], ...metaRoutes()]);
  for (let i = 0; i < 2; i++) {
    const state = (await startMeta(agent)).searchParams.get('state');
    expect((await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`)).headers.location).toBe('/');
  }
  expect((await Account.find()).map((a) => [a.externalId, a.isDemo])).toEqual([['11', false]]);
  expect((await Connection.find()).map((c) => c.status)).toEqual(['connected']);
});

test('a failed account list after sign-in still keeps the login', async () => {
  const agent = await setup();
  stubFetch([['/me/adaccounts', { error: { code: 17 } }, 400], ...metaRoutes()]);
  const state = (await startMeta(agent)).searchParams.get('state');
  const res = await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`);
  expect(res.headers.location).toMatch(/accounts$/);
  expect((await Connection.findOne())!.status).toBe('choose_accounts');
});

test('an OAuth state works once and only for the person who started it', async () => {
  const agent = await setup();
  const { state } = await connectMeta(agent);
  const replay = await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`);
  expect(replay.headers.location).toBe('/networks?problem=expired');

  const stolen = (await startMeta(agent)).searchParams.get('state');
  const { agent: other } = await userOf('owner');
  const res = await other.get(`/api/oauth/meta/callback?code=abc&state=${stolen}`);
  expect(res.headers.location).toBe('/networks?problem=expired');
  expect(await OAuthState.countDocuments()).toBe(0);
  expect(await Connection.countDocuments()).toBe(1);
});

test('refuses a login where ads permission was unticked', async () => {
  const agent = await setup();
  stubFetch([['/me/permissions', { data: [{ permission: 'ads_read', status: 'declined' }] }], ...metaRoutes()]);
  const state = (await startMeta(agent)).searchParams.get('state');
  const res = await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`);
  expect(res.headers.location).toBe('/networks?problem=permission');
  expect(await Connection.countDocuments()).toBe(0);
});

describe('ad creation sign-in', () => {
  const allow = (...names: string[]): [string, unknown] => ['/me/permissions', { data: names.map((permission) => ({ permission, status: 'granted' })) }];
  const ALL = ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'pages_manage_ads', 'business_management'];
  const start = (agent: any, connectionId: string) => agent.post('/api/connections/meta/publish/start').send({ connectionId });
  const finish = async (agent: any, id: string) => {
    const state = new URL((await start(agent, id).expect(200)).body.url).searchParams.get('state');
    return (await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`).expect(303)).headers.location;
  };
  async function admin() {
    const agent = await setup();
    await User.updateOne({ email: owner.email }, { platformAdmin: true });
    const { id } = await connectMeta(agent);
    return { agent, id };
  }
  afterEach(() => { delete process.env.META_PUBLISH_CONFIG_ID; });

  test('asks for the publishing permissions, or uses the configuration when there is one', async () => {
    const { agent, id } = await admin();
    const url = new URL((await start(agent, id).expect(200)).body.url);
    expect(url.searchParams.get('scope')).toBe(ALL.join(','));
    expect(url.searchParams.get('auth_type')).toBe('rerequest');
    expect(url.searchParams.has('config_id')).toBe(false);
    process.env.META_PUBLISH_CONFIG_ID = '555';
    const configured = new URL((await start(agent, id).expect(200)).body.url);
    expect([configured.searchParams.get('config_id'), configured.searchParams.has('scope')]).toEqual(['555', false]);
  });

  test('is only for the owner who is a Puppy admin, and only for their own connection', async () => {
    const agent = await setup();
    const { id } = await connectMeta(agent);
    await start(agent, id).expect(403);
    const { agent: viewer } = await userOf('viewer');
    await start(viewer, id).expect(403);
    const { agent: other, tenantId } = await userOf('owner');
    await User.updateOne({ tenantId }, { platformAdmin: true });
    await start(other, id).expect(404);
    await start(other, 'nope').expect(404);
    expect(await OAuthState.countDocuments()).toBe(0);
  });

  test('updates the same connection and keeps its accounts', async () => {
    const { agent, id } = await admin();
    await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11'] }).expect(200);
    const before = (await Connection.findById(id).select('+sealedToken'))!;
    stubFetch([allow(...ALL), ...metaRoutes()]);
    expect(await finish(agent, id)).toBe('/networks');
    const after = (await Connection.find().select('+sealedToken'));
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id, status: 'connected', canPublish: true, grantedScopes: ALL });
    expect(after[0]!.sealedToken).not.toBe(before.sealedToken);
    expect(after[0]!.available).toHaveLength(2);
    expect(await Account.countDocuments()).toBe(1);
    expect((await agent.get('/api/connections')).body[0].canPublish).toBe(true);
  });

  test('stays off when a needed permission is missing, or the sign-in is cancelled', async () => {
    const { agent, id } = await admin();
    stubFetch([allow('ads_read', 'ads_management'), ...metaRoutes()]);
    expect(await finish(agent, id)).toBe('/networks?problem=publish_permission');
    expect(await Connection.findById(id)).toMatchObject({ canPublish: false, grantedScopes: ['ads_read', 'ads_management'] });
    const state = new URL((await start(agent, id)).body.url).searchParams.get('state');
    const res = await agent.get(`/api/oauth/meta/callback?error=access_denied&state=${state}`);
    expect(res.headers.location).toBe('/networks?problem=publish_cancelled');
  });

  test('refuses a different Facebook login and changes nothing', async () => {
    const { agent, id } = await admin();
    const before = (await Connection.findById(id).select('+sealedToken'))!;
    stubFetch([['/me?', { id: '901', name: 'Ravi' }], allow(...ALL), ...metaRoutes()]);
    expect(await finish(agent, id)).toBe('/networks?problem=other_login');
    const all = await Connection.find().select('+sealedToken');
    expect(all.map((c) => [c.sealedToken, c.canPublish])).toEqual([[before.sealedToken, false]]);
  });

  test('a normal sign-in never turns it on, keeps it on, and turns it off when the permission is gone', async () => {
    const { agent, id } = await admin();
    const signInAgain = async () => {
      const state = (await startMeta(agent)).searchParams.get('state');
      await agent.get(`/api/oauth/meta/callback?code=abc&state=${state}`).expect(303);
      return (await Connection.findById(id))!.canPublish;
    };
    stubFetch([allow(...ALL), ...metaRoutes()]);
    expect(await signInAgain()).toBe(false);
    await finish(agent, id);
    expect(await signInAgain()).toBe(true);
    stubFetch(metaRoutes());
    expect(await signInAgain()).toBe(false);
  });
});

test('one tenant cannot see, change or delete another tenant’s connection', async () => {
  const agent = await setup();
  const { id } = await connectMeta(agent);
  await agent.get(`/api/connections/${id}/available`);
  await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11'] }).expect(200);
  const { agent: other } = await userOf('owner');
  expect((await other.get('/api/connections')).body).toEqual([]);
  expect((await other.get('/api/dashboard?days=7')).body.mode).toBe('empty');
  await other.get(`/api/connections/${id}/available`).expect(404);
  await other.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11'] }).expect(400);
  await other.delete(`/api/connections/${id}`).expect(404);
  expect(await Account.countDocuments()).toBe(1);
});

test('sample data is replaced by the first real account and cannot return beside it', async () => {
  const agent = await setup();
  await agent.post('/api/demo').expect(201);
  expect((await agent.get('/api/dashboard?days=7')).body.mode).toBe('demo');
  const { id } = await connectMeta(agent);
  await agent.get(`/api/connections/${id}/available`);
  await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11'] }).expect(200);
  expect(await Account.countDocuments({ isDemo: true })).toBe(0);
  expect((await agent.get('/api/dashboard?days=7')).body.mode).toBe('live');
  await agent.post('/api/demo').expect(409);
});

test('disconnect removes the login, its accounts and its numbers', async () => {
  const agent = await setup();
  const { id } = await connectMeta(agent);
  await agent.get(`/api/connections/${id}/available`);
  await agent.put(`/api/connections/${id}/accounts`).send({ externalIds: ['11'] });
  const account = (await Account.findOne())!;
  await Metric.create({ tenantId: account.tenantId, accountId: account._id, campaignId: '1', date: '2026-12-01', spendMicros: 1, impressions: 1, clicks: 1, results: 0, syncId: 'x' });
  await AdMetric.create({ tenantId: account.tenantId, accountId: account._id, campaignId: '1', adsetId: '2', adId: '3', date: '2026-12-01', spendMicros: 1, impressions: 1, clicks: 1, results: 0, syncId: 'x' });
  await Creative.create({ tenantId: account.tenantId, accountId: account._id, creativeId: 'k', kind: 'image' });
  await agent.delete(`/api/connections/${id}`).expect(200);
  expect([await Connection.countDocuments(), await Account.countDocuments(), await Metric.countDocuments(), await AdMetric.countDocuments(), await Creative.countDocuments()]).toEqual([0, 0, 0, 0, 0]);
});

test('an ad picture opens only for its own workspace, and cannot run code', async () => {
  const { agent, tenantId } = await userOf('viewer');
  const picture = await Creative.create({ tenantId, accountId: new Types.ObjectId(), creativeId: 'k', kind: 'image', image: Buffer.from('<svg/>'), imageType: 'image/svg+xml' });
  const res = await agent.get(`/api/ad-images/${picture._id}`).expect(200);
  expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  const { agent: other } = await userOf('owner');
  await other.get(`/api/ad-images/${picture._id}`).expect(404);
  await other.get('/api/ad-images/not-an-id').expect(404);
  expect((await other.get('/api/ads?days=7')).body).toMatchObject({ mode: 'empty', ads: [], adsets: [] });
  await other.get('/api/ads?days=9').expect(400);
});

test('an ad preview opens only for an ad of this workspace, and only from Meta', async () => {
  const { agent, tenantId } = await userOf('viewer');
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: 'u', status: 'connected', connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: 't' }), tokenContext({ tenantId, network: 'meta' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '1', name: 'A', currency: 'INR', timezone: 'Asia/Kolkata' });
  await AdMetric.create({ tenantId, accountId: account._id, campaignId: 'c', adsetId: 's', adId: '77', date: '2026-12-01', spendMicros: 1, impressions: 1, clicks: 0, results: 0, syncId: 'x' });
  const iframe = (src: string) => ({ data: [{ body: `<iframe src="${src}" width="320" height="600"></iframe>` }] });
  stubFetch([['/77/previews', iframe('https://business.facebook.com/ads/api/preview_iframe.php?d=abc&amp;t=xyz')]]);
  const ok = await agent.get(`/api/ad-preview?ad=${account._id}:77`).expect(200);
  expect(ok.body).toEqual({ url: 'https://business.facebook.com/ads/api/preview_iframe.php?d=abc&t=xyz', width: 320, height: 600 });
  expect(ok.headers['content-security-policy']).toContain('frame-src');
  jest.restoreAllMocks();
  stubFetch([['/77/previews', iframe('https://evil.example.com/x')]]);
  await agent.get(`/api/ad-preview?ad=${account._id}:77`).expect(404);
  await agent.get(`/api/ad-preview?ad=${account._id}:78`).expect(404);
  await agent.get('/api/ad-preview?ad=nope').expect(400);
  const { agent: other } = await userOf('owner');
  await other.get(`/api/ad-preview?ad=${account._id}:77`).expect(404);
});
