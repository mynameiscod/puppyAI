import { clearDb, startDb, stopDb, stubFetch } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queuePublish: jest.fn(async () => undefined), queueMedia: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { queuePublish } from '../src/jobs/queue';
import { signIn } from '../src/middleware/auth';
import { Account, AdDraft, Alert, Connection, Tenant, User } from '../src/models';
import { seal } from '../src/services/crypto';
import { addDays, todayIn } from '../src/services/dates';
import { checkAlerts } from '../src/services/performance';
import { DraftError, PLATFORMS, type AdPlatform } from '../src/services/platforms';
import { checkReviews, failStale, publishDraft } from '../src/services/publish';
import { tokenContext } from '../src/services/sync';

/** One ad on several platforms. Google here is a stand-in: only its place in the machinery is tested. */
const app = createApp();
const TZ = 'Asia/Kolkata', today = todayIn(TZ);
let refuse = '';
const made: string[] = [];
const google: AdPlatform = {
  name: 'Google', manager: 'Google Ads',
  check: () => [],
  minimumDailyBudget: async () => 100,
  prepareMedia: async () => undefined,
  preview: async () => ({ url: 'https://example.com/g', width: 1, height: 1 }),
  async publish({ once }) {
    await once('campaignId', async () => { made.push('campaign'); return 'g1'; });
    if (refuse) throw new DraftError(refuse);
    await once('adId', async () => { made.push('ad'); return 'g2'; });
  },
  review: async () => ({ status: 'rejected', note: 'Too many capitals.' }),
  outdated: (changed) => (changed.includes('dailyBudget') ? ['campaignId', 'adId'] : changed.length ? ['adId'] : []),
};
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => { PLATFORMS.google = google; refuse = ''; made.length = 0; });
afterEach(async () => { delete PLATFORMS.google; jest.restoreAllMocks(); (queuePublish as jest.Mock).mockClear(); await clearDb(); });

async function workspace(performance: object | null = null) {
  const tenantId = (await Tenant.create({ name: 'CB', performance }))._id;
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role: 'owner', platformAdmin: true });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  for (const network of ['meta', 'google'] as const) {
    const connection = await Connection.create({ tenantId, network, externalUserId: '900', status: 'connected', canPublish: true, connectedAt: new Date(),
      sealedToken: seal(JSON.stringify({ accessToken: 'T' }), tokenContext({ tenantId, network })) });
    await Account.create({ tenantId, connectionId: connection._id, network, externalId: '7', name: network, currency: 'INR', timezone: TZ });
  }
  return { tenantId, agent: request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any };
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const routes: [string, unknown, number?][] = [['/act_7?', { currency: 'INR', min_daily_budget: 9322 }], ['/adimages', { images: { a: { hash: 'h1' } } }], ['/campaigns', { id: '100' }],
  ['/adsets', { id: '200' }], ['/adcreatives', { id: '300' }], ['/ads', { id: '400' }], ['/400?', { effective_status: 'PAUSED' }]];
async function both(agent: any, meta = 500, googleBudget = 300) {
  const { id } = (await agent.post('/api/drafts').send({}).expect(201)).body;
  await agent.put(`/api/drafts/${id}`).send({
    name: 'Java batch', objective: 'leads', startDate: addDays(today, 1), endDate: addDays(today, 3),
    targets: { meta: { pageId: '55', leadFormId: '77', dailyBudget: meta }, google: { dailyBudget: googleBudget } },
    targeting: { cities: [{ key: '1', name: 'Hyderabad', radius: 25 }] }, creative: { primaryText: 'Learn Java', headline: 'New batch', cta: 'APPLY_NOW' },
  }).expect(200);
  await agent.post(`/api/drafts/${id}/media`).set('Content-Type', 'application/octet-stream').send(PNG).expect(200);
  return id as string;
}
const approve = (agent: any, id: string) => agent.post(`/api/drafts/${id}/approve`);
const publishAll = (id: string) => Promise.all((['meta', 'google'] as const).map((n) => publishDraft(new Types.ObjectId(id), n)));
const parts = async (id: string) => (await AdDraft.findById(id))!.toObject().targets!;

test('filled in once and approved once, the ad goes to every chosen platform', async () => {
  const { agent } = await workspace();
  stubFetch(routes);
  const id = await both(agent);
  const { body } = await approve(agent, id).expect(202);
  expect(body.targets.map((t: any) => [t.network, t.status, t.dailyBudget])).toEqual([['meta', 'approved', 500], ['google', 'approved', 300]]);
  expect((queuePublish as jest.Mock).mock.calls.map(([, n]) => n)).toEqual(['meta', 'google']);
  await publishAll(id);
  expect(await parts(id)).toMatchObject({ meta: { status: 'published', ids: { adId: '400' } }, google: { status: 'published', ids: { adId: 'g2' } } });
  await approve(agent, id).expect(409);
  await agent.put(`/api/drafts/${id}`).send({ name: 'x' }).expect(409);
});

test('when one platform fails the other still goes through, and trying again touches only the failed one', async () => {
  const { agent, tenantId } = await workspace();
  let calls = stubFetch(routes);
  const id = await both(agent);
  refuse = 'The headline is too long.';
  await approve(agent, id).expect(202);
  await publishAll(id);
  expect(await parts(id)).toMatchObject({ meta: { status: 'published', error: null }, google: { status: 'failed', error: 'The headline is too long.' } });

  // The text can be corrected for Google. What Meta already has stays as it is.
  await agent.put(`/api/drafts/${id}`).send({ creative: { headline: 'Short' }, endDate: addDays(today, 2) }).expect(200);
  await agent.put(`/api/drafts/${id}`).send({ targets: { meta: { dailyBudget: 900 } } }).expect(409);
  await agent.put(`/api/drafts/${id}`).send({ targets: { google: null } }).expect(409);
  await agent.delete(`/api/drafts/${id}`).expect(409);
  expect(await parts(id)).toMatchObject({ meta: { status: 'published', endsOn: addDays(today, 3), ids: { creativeId: '300', adId: '400' } }, google: { status: 'draft', ids: { campaignId: 'g1' } } });
  refuse = '';
  jest.restoreAllMocks();
  calls = stubFetch(routes);
  (queuePublish as jest.Mock).mockClear();
  await approve(agent, id).expect(202);
  expect((queuePublish as jest.Mock).mock.calls.map(([, n]) => n)).toEqual(['google']);
  await publishAll(id);
  expect(calls.mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  expect(made).toEqual(['campaign', 'ad']);
  expect((await parts(id)).google!.status).toBe('published');
  await checkReviews(tenantId);
  await checkAlerts(tenantId);
  expect(await parts(id)).toMatchObject({ meta: { status: 'published' }, google: { status: 'rejected' } });
  expect(await Alert.find({ tenantId, kind: 'ad_rejected' }).lean()).toEqual([expect.objectContaining({ detail: 'Too many capitals.' })]);
});

test('a problem on one platform stops the approval, says which one, and the limits add all platforms up', async () => {
  const { agent, tenantId } = await workspace({ dailyBudgetLimit: 1000 });
  stubFetch(routes);
  const low = await both(agent, 500, 50);
  expect((await approve(agent, low).expect(400)).body.problems).toEqual(['Google: The daily budget is too low. This ad account needs at least ₹100 a day.']);
  const over = await both(agent, 600, 500);
  expect((await approve(agent, over).expect(400)).body.problems).toEqual([expect.stringMatching(/₹1,100 a day is above your limit of ₹1,000/)]);
  expect(queuePublish).not.toHaveBeenCalled();
  expect((await AdDraft.find({ tenantId })).flatMap((d) => [d.targets!.meta!.status, d.targets!.google!.status])).toEqual(['draft', 'draft', 'draft', 'draft']);
  // What Meta already has counts when Google is tried again.
  const id = await both(agent, 600, 300);
  refuse = 'No.';
  await approve(agent, id).expect(202);
  await publishAll(id);
  await agent.put(`/api/drafts/${id}`).send({ targets: { google: { dailyBudget: 500 } } }).expect(200);
  expect((await approve(agent, id).expect(400)).body.problems).toEqual([expect.stringMatching(/₹500 a day .*because what this ad already has takes ₹600/)]);
  await Tenant.updateOne({ _id: tenantId }, { performance: { dailyBudgetLimit: null, monthlyBudget: 100 } });
  expect((await approve(agent, id).expect(400)).body.problems).toEqual([expect.stringMatching(/monthly ceiling/)]);
});

test('platforms are added and taken off, and one Puppy cannot create on is refused', async () => {
  const { agent } = await workspace();
  stubFetch(routes);
  const id = await both(agent);
  expect((await agent.put(`/api/drafts/${id}`).send({ targets: { meta: null } }).expect(200)).body.targets.map((t: any) => t.network)).toEqual(['google']);
  await agent.put(`/api/drafts/${id}`).send({ targets: { google: null } }).expect(200);
  expect((await approve(agent, id).expect(400)).body.problems).toEqual(['Choose at least one platform.']);
  delete PLATFORMS.google;
  expect((await agent.put(`/api/drafts/${id}`).send({ targets: { google: {} } }).expect(400)).body.error).toMatch(/coming soon/);
  expect((await agent.put(`/api/drafts/${id}`).send({ targets: { meta: {} } }).expect(200)).body.targets[0]).toMatchObject({ network: 'meta', accountId: expect.any(String) });
});

test('nothing can be changed while a platform is still being created, and every dead job is shown as failed', async () => {
  const { agent, tenantId } = await workspace();
  stubFetch(routes);
  const id = await both(agent);
  await approve(agent, id).expect(202);
  refuse = 'No.';
  await publishDraft(new Types.ObjectId(id), 'google');
  await agent.put(`/api/drafts/${id}`).send({ name: 'x' }).expect(409);
  await approve(agent, id).expect(409);
  await AdDraft.updateOne({ _id: id }, { $set: { 'targets.google.status': 'publishing', updatedAt: new Date(Date.now() - 3600_000) } }, { timestamps: false });
  await failStale(tenantId);
  expect(await parts(id)).toMatchObject({ meta: { status: 'failed', error: expect.stringMatching(/Check Ads Manager/) }, google: { status: 'failed', error: expect.stringMatching(/Check Google Ads/) } });
});
