import { clearDb, startDb, stopDb } from './setup';
import nock from 'nock';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queuePublish: jest.fn(async () => undefined), queueMedia: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, Activity, AdMetric, Connection, Metric, Tenant, User } from '../src/models';
import { seal } from '../src/services/crypto';
import { addDays, todayIn } from '../src/services/dates';
import { tokenContext } from '../src/services/sync';

/** Pausing and restarting real spending, against a stand-in for Meta that refuses every call it was not told about. */
const app = createApp();
const HOST = 'https://graph.facebook.com';
const TZ = 'Asia/Kolkata';
const today = todayIn(TZ);
beforeAll(async () => { await startDb(); nock.disableNetConnect(); nock.enableNetConnect(/127\.0\.0\.1|localhost/); });
afterAll(async () => { nock.cleanAll(); nock.enableNetConnect(); nock.restore(); await stopDb(); });
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { jest.restoreAllMocks(); nock.cleanAll(); await clearDb(); });

/** Campaign 10 holds ad sets 20 and 21. Ad set 20 holds ads 30 and 31, and ad set 21 holds ad 32. */
type Thing = { status: string; daily_budget?: string; lifetime_budget?: string; end_time?: string };
function fakeMeta(over: Record<string, Partial<Thing>> = {}, post: { status?: number; body?: object } = {}) {
  const s: Record<string, Thing> = { 10: { status: 'ACTIVE' }, 20: { status: 'ACTIVE', daily_budget: '50000' }, 21: { status: 'ACTIVE', daily_budget: '30000' }, 30: { status: 'ACTIVE' }, 31: { status: 'ACTIVE' }, 32: { status: 'ACTIVE' } };
  for (const [id, o] of Object.entries(over)) Object.assign(s[id]!, o);
  const sent: { id: string; status: string; token: string }[] = [];
  const setOf = (id: string) => (id[0] !== '3' ? null : id === '32' ? '21' : '20');
  const effective = (id: string) => (s['10']!.status !== 'ACTIVE' && id !== '10' ? 'CAMPAIGN_PAUSED' : setOf(id) && s[setOf(id)!]!.status !== 'ACTIVE' ? 'ADSET_PAUSED' : s[id]!.status);
  const one = (id: string) => ({ id, name: `Thing ${id}`, account_id: '7', effective_status: effective(id), ...s[id],
    ...(setOf(id) ? { adset: { name: `Thing ${setOf(id)}`, ...s[setOf(id)!] } } : {}), ...(id !== '10' ? { campaign: { name: 'Thing 10', ...s['10'] } } : {}) });
  nock(HOST).persist().get(/\/\d\d$/).query(true).reply((req: Request) => [200, one(/\/(\d\d)\?/.exec(req.url)![1]!)]);
  nock(HOST).persist().get(/\/\d\d\/(adsets|ads)$/).query(true).reply((req: Request) => [200, { data: (req.url.includes('/adsets') ? ['20', '21'] : ['30', '31', '32'].filter((id) => req.url.includes('/10/') || req.url.includes(`/${setOf(id)}/`))).map(one) }]);
  nock(HOST).persist().post(/\/\d\d$/).reply(async (req: Request) => {
    const id = req.url.split('/').pop()!, status = String((await req.formData()).get('status'));
    sent.push({ id, status, token: String(req.headers.get('authorization')) });
    if (!post.status) s[id]!.status = status;
    return [post.status ?? 200, post.body ?? { success: true }] as any;
  });
  return { sent, s };
}

async function sessionOf(role: 'owner' | 'viewer', tenantId: Types.ObjectId, platformAdmin = false) {
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role, platformAdmin });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
async function workspace({ canPublish = true, performance = null as object | null, spent = 0 } = {}) {
  const tenantId = (await Tenant.create({ name: 'CB', performance }))._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: '900', login: 'Asha', status: 'connected', canPublish, connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: 'USER-TOKEN' }), tokenContext({ tenantId, network: 'meta' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '7', name: 'Main', currency: 'INR', timezone: TZ });
  const base = { tenantId, accountId: account._id, campaignId: '10', campaignName: 'C', date: addDays(today, -1), impressions: 1, clicks: 1, results: 1, syncId: 'x' };
  await Metric.create({ ...base, date: today, campaignStatus: 'ACTIVE', spendMicros: spent * 1e6 });
  for (const [adsetId, adId] of [['20', '30'], ['20', '31'], ['21', '32']]) await AdMetric.create({ ...base, adsetId, adsetStatus: 'ACTIVE', adId, adStatus: 'ACTIVE', spendMicros: 1 });
  return { tenantId, connection, account, owner: await sessionOf('owner', tenantId, true), key: (id: string) => `${account._id}:${id}` };
}
const look = (agent: any, level: string, key: string) => agent.get('/api/ad-control').query({ level, key });
const change = (agent: any, level: string, key: string, action: string) => agent.post('/api/ad-control').send({ level, key, action });

test('pausing an ad changes only that ad, is saved, and is written in the activity list', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeMeta();
  expect((await change(owner, 'ad', key('30'), 'pause').expect(200)).body).toEqual({ status: 'PAUSED' });
  expect(sent).toEqual([{ id: '30', status: 'PAUSED', token: 'Bearer USER-TOKEN' }]);
  expect((await AdMetric.find().sort({ adId: 1 })).map((m) => m.adStatus)).toEqual(['PAUSED', 'ACTIVE', 'ACTIVE']);
  expect((await Activity.find()).map((a) => [a.actor, a.text])).toEqual([['Asha', 'Paused the ad "Thing 30" on Meta']]);
  const { ads } = (await owner.get('/api/ads?days=7').expect(200)).body;
  expect(ads.find((a: any) => a.key === key('30'))).toMatchObject({ status: 'PAUSED', running: false, canControl: true });
});

test('pausing an ad set or a campaign also updates everything inside it', async () => {
  const { owner, key } = await workspace();
  fakeMeta();
  await change(owner, 'adset', key('20'), 'pause').expect(200);
  expect((await AdMetric.find().sort({ adId: 1 })).map((m) => [m.adsetStatus, m.adStatus])).toEqual([['PAUSED', 'ADSET_PAUSED'], ['PAUSED', 'ADSET_PAUSED'], ['ACTIVE', 'ACTIVE']]);
  await change(owner, 'campaign', key('10'), 'pause').expect(200);
  expect((await Metric.findOne())!.campaignStatus).toBe('PAUSED');
  expect((await AdMetric.find()).flatMap((m) => [m.adsetStatus, m.adStatus])).toEqual(Array(6).fill('CAMPAIGN_PAUSED'));
  expect((await owner.get('/api/ads?days=7')).body.campaigns).toEqual([{ key: key('10'), name: 'C', status: 'PAUSED', canControl: true, canEdit: false }]);
});

test('restarting sends ACTIVE to that one thing, never to what is above it', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeMeta({ 20: { status: 'PAUSED' }, 30: { status: 'PAUSED' } });
  const now = (await look(owner, 'ad', key('30')).expect(200)).body;
  expect(now).toMatchObject({ state: 'paused', dailyBudget: 500, budgetOn: 'adset' });
  expect(now.warnings).toEqual(['Its ad set "Thing 20" is also paused. This ad will not run until you restart that too.']);
  expect((await change(owner, 'ad', key('30'), 'restart').expect(200)).body.status).toBe('ADSET_PAUSED');
  expect(sent.map((s) => [s.id, s.status])).toEqual([['30', 'ACTIVE']]);
});

test('looking changes nothing, and a campaign budget adds up only the ad sets that would run', async () => {
  const { owner, key } = await workspace();
  const { sent, s } = fakeMeta({ 10: { status: 'PAUSED' } });
  expect((await look(owner, 'campaign', key('10'))).body).toMatchObject({ dailyBudget: 800, budgetOn: 'adset', warnings: [] });
  s['21']!.end_time = '2020-01-01T00:00:00+0530';
  expect((await look(owner, 'campaign', key('10'))).body.dailyBudget).toBe(500);
  s['10']!.lifetime_budget = '900000';
  expect((await look(owner, 'campaign', key('10'))).body).toMatchObject({ dailyBudget: null, totalBudget: 9000, budgetOn: 'campaign' });
  Object.assign(s['20']!, { status: 'PAUSED' }); Object.assign(s['21']!, { status: 'PAUSED' });
  expect((await look(owner, 'campaign', key('10'))).body.warnings[0]).toMatch(/All of its ad sets are paused/);
  expect(sent).toEqual([]);
});

test('a restart above the monthly ceiling shows a warning, and an ended one says so', async () => {
  const { owner, key } = await workspace({ performance: { monthlyBudget: 1000 }, spent: 900 });
  const { s } = fakeMeta({ 20: { status: 'PAUSED' } });
  expect((await look(owner, 'adset', key('20'))).body.warnings).toEqual([expect.stringMatching(/above your monthly ceiling of ₹1,000/)]);
  s['20']!.end_time = '2020-01-01T00:00:00+0530';
  expect((await look(owner, 'adset', key('20'))).body.warnings[0]).toMatch(/end date has passed/);
});

test('already in that state: nothing is sent, and Puppy corrects what it shows', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeMeta({ 30: { status: 'PAUSED' } });
  await change(owner, 'ad', key('30'), 'pause').expect(200);
  expect(sent).toEqual([]);
  expect((await AdMetric.findOne({ adId: '30' }))!.adStatus).toBe('PAUSED');
  expect(await Activity.countDocuments()).toBe(0);
});

test('when Meta refuses or does not answer, nothing is saved or logged', async () => {
  const { owner, key } = await workspace();
  fakeMeta({}, { status: 400, body: { error: { code: 100, error_user_msg: 'This ad cannot be edited.' } } });
  expect((await change(owner, 'ad', key('30'), 'pause').expect(502)).body.error).toBe('Meta did not accept this. This ad cannot be edited.');
  nock.cleanAll();
  fakeMeta({}, { status: 503, body: {} });
  expect((await change(owner, 'ad', key('30'), 'pause').expect(502)).body.error).toMatch(/may or may not have happened/);
  expect((await AdMetric.findOne({ adId: '30' }))!.adStatus).toBe('ACTIVE');
  expect(await Activity.countDocuments()).toBe(0);
});

test('archived things, and things in another ad account, are left alone', async () => {
  const { owner, key, account } = await workspace();
  const { sent } = fakeMeta({ 30: { status: 'ARCHIVED' } });
  await change(owner, 'ad', key('30'), 'restart').expect(400);
  await Account.updateOne({ _id: account._id }, { externalId: '8' });
  await change(owner, 'ad', key('31'), 'pause').expect(400);
  expect(sent).toEqual([]);
});

test('only an owner allowed to create ads, with a login that allows it, and only what Puppy has read', async () => {
  const { tenantId, connection, owner, key } = await workspace();
  const { sent } = fakeMeta();
  const other = await workspace();
  await change(request(app) as any, 'ad', key('30'), 'pause').expect(403);
  await change(request.agent(app).set('X-Puppy', '1'), 'ad', key('30'), 'pause').expect(401);
  await change(await sessionOf('viewer', tenantId, true), 'ad', key('30'), 'pause').expect(403);
  await change(await sessionOf('owner', tenantId), 'ad', key('30'), 'pause').expect(403);
  await change(other.owner, 'ad', key('30'), 'pause').expect(400);
  await change(owner, 'ad', key('99'), 'pause').expect(400);
  await change(owner, 'ad', `${key('30')}/x`, 'pause').expect(400);
  await change(owner, 'ad', key('30'), 'delete').expect(400);
  await Connection.updateOne({ _id: connection._id }, { canPublish: false });
  expect((await change(owner, 'ad', key('30'), 'pause').expect(400)).body.error).toMatch(/Turn on ad creation/);
  expect((await owner.get('/api/ads?days=7')).body).toMatchObject({ readOnly: ['meta'], ads: [{ canControl: false }, { canControl: false }, { canControl: false }] });
  expect(sent).toEqual([]);
});
