import { clearDb, startDb, stopDb, stubFetch } from './setup';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queuePublish: jest.fn(async () => undefined), queueMedia: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { env } from '../src/env';
import { queueMedia, queuePublish } from '../src/jobs/queue';
import { signIn } from '../src/middleware/auth';
import { Account, Activity, AdDraft, Alert, Connection, IdeaSet, Metric, Tenant, User } from '../src/models';
import { seal } from '../src/services/crypto';
import { addDays, dayStart, todayIn } from '../src/services/dates';
import { checkAlerts } from '../src/services/performance';
import { checkReviews, prepareMedia, publishDraft } from '../src/services/publish';
import { tokenContext } from '../src/services/sync';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); (queuePublish as jest.Mock).mockClear(); (queueMedia as jest.Mock).mockClear(); await clearDb(); });

const TZ = 'Asia/Kolkata';
const today = todayIn(TZ);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);

async function workspace(role: 'owner' | 'viewer' = 'owner', canPublish = true) {
  const tenant = await Tenant.create({ name: 'CB' });
  const tenantId = tenant._id;
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role, platformAdmin: true });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: '900', status: 'connected', canPublish, connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: 'USER-TOKEN' }), tokenContext({ tenantId, network: 'meta' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '7', name: 'Main', currency: 'INR', timezone: TZ });
  return { agent: request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any, tenantId, account, connection };
}
const ready = {
  name: 'Java batch – Hyderabad', objective: 'leads', targets: { meta: { pageId: '55', pageName: 'CodeBegun', leadFormId: '77', dailyBudget: 500 } },
  startDate: addDays(today, 1), endDate: addDays(today, 3),
  targeting: { cities: [{ key: '1035921', name: 'Hyderabad', radius: 25 }], ageMin: 20, ageMax: 30, genders: 'all', languages: [{ key: 46, name: 'Hindi' }], advantageAudience: false },
  creative: { primaryText: 'Learn Java', headline: 'New batch', description: 'Free demo', cta: 'APPLY_NOW' },
};
const account7: [string, unknown] = ['/act_7?', { currency: 'INR', min_daily_budget: 9322 }];
const metaRoutes = (): [string, unknown, number?][] => [
  account7, ['/adimages', { images: { a: { hash: 'h1' } } }], ['/campaigns', { id: '100' }], ['/adsets', { id: '200' }], ['/adcreatives', { id: '300' }], ['/ads', { id: '400' }],
];
const upload = (agent: any, id: string, file: Buffer) => agent.post(`/api/drafts/${id}/media`).set('Content-Type', 'application/octet-stream').send(file);
async function readyDraft(agent: any, over: object = {}) {
  const { body } = await agent.post('/api/drafts').send({}).expect(201);
  await agent.put(`/api/drafts/${body.id}`).send({ ...ready, ...over }).expect(200);
  await upload(agent, body.id, PNG).expect(200);
  return body.id as string;
}
const budget = (dailyBudget: number) => ({ targets: { meta: { ...ready.targets.meta, dailyBudget } } });
const metaOf = async (id: unknown) => (await AdDraft.findById(id as string))!.toObject().targets!.meta!;
const posts = (calls: ReturnType<typeof stubFetch>) => calls.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => String(url).split('/').at(-1));

test('an approved idea becomes a draft; one not approved, or of another workspace, does not', async () => {
  const { agent, tenantId, account } = await workspace();
  const idea = { name: 'Proof', format: 'carousel', primaryText: 'Text', headline: 'Head', description: 'Desc', cta: 'SIGN_UP', status: 'approved' };
  const set = await IdeaSet.create({ tenantId, state: 'done', createdBy: 'A', ideas: [idea, { ...idea, status: 'new' }] });
  const { body } = await agent.post('/api/drafts').send({ ideaSetId: String(set._id), n: 0 }).expect(201);
  expect(body).toMatchObject({ name: 'Proof', targets: [{ network: 'meta', status: 'draft', accountId: String(account._id) }], ideaIndex: 0,
    creative: { format: 'image', primaryText: 'Text', headline: 'Head', description: 'Desc', cta: 'SIGN_UP', hasMedia: false } });
  await agent.post('/api/drafts').send({ ideaSetId: String(set._id), n: 1 }).expect(400);
  const other = await workspace();
  await other.agent.post('/api/drafts').send({ ideaSetId: String(set._id), n: 0 }).expect(400);
  await other.agent.get(`/api/drafts/${body.id}`).expect(404);
  await other.agent.put(`/api/drafts/${body.id}`).send({ name: 'x' }).expect(404);
  await other.agent.delete(`/api/drafts/${body.id}`).expect(404);
  expect((await other.agent.get('/api/drafts')).body.drafts).toEqual([]);
});

test('only the owner can use drafts, and only with ad creation turned on', async () => {
  const viewer = await workspace('viewer');
  await viewer.agent.get('/api/drafts').expect(403);
  await viewer.agent.post('/api/drafts').send({}).expect(403);
  await viewer.agent.get('/api/publish/pages').expect(403);
  await request(app).get('/api/drafts').expect(401);
  const { agent, account } = await workspace('owner', false);
  expect((await agent.get('/api/publish/pages').expect(400)).body.error).toMatch(/Turn on ad creation/);
  const { body } = await agent.post('/api/drafts').send({}).expect(201);
  expect(body.targets[0].accountId).toBeNull();
  await agent.put(`/api/drafts/${body.id}`).send({ ...ready, targets: { meta: { ...ready.targets.meta, accountId: String(account._id) } } }).expect(200);
  const refused = await agent.post(`/api/drafts/${body.id}/approve`).expect(400);
  expect(refused.body.problems).toContain('Turn on ad creation for this Meta login on the Ad networks page first.');
  expect(queuePublish).not.toHaveBeenCalled();
});

test('saves only valid fields, and never the status or Meta ids', async () => {
  const { agent } = await workspace();
  const { id } = (await agent.post('/api/drafts').send({})).body;
  for (const bad of [budget(1.5), { targets: { tiktok: {} } }, { targets: [] }, { targets: { meta: 'x' } }, { startDate: 'soon' }, { targeting: { ageMin: 5 } }, { targets: { meta: { pageId: '../me' } } }, { creative: { cta: 'BUY' } },
    { targeting: { cities: [{ key: '1', name: 'x', radius: 5 }] } }, { name: { $ne: '' } }]) await agent.put(`/api/drafts/${id}`).send(bad).expect(400);
  await agent.put(`/api/drafts/${id}`).send({ targets: { meta: { accountId: String(new Types.ObjectId()) } } }).expect(400);
  const { body } = await agent.put(`/api/drafts/${id}`).send({ name: 'A', targets: { meta: { status: 'approved', ids: { adId: '1' } } }, targeting: { ageMin: 21 } }).expect(200);
  expect(body).toMatchObject({ name: 'A', targets: [{ status: 'draft', adId: null }], targeting: { ageMin: 21, ageMax: 65 } });
});

test('media is checked by its content, replaces the old file, and goes with the draft', async () => {
  const { agent, tenantId } = await workspace();
  const { id } = (await agent.post('/api/drafts').send({})).body;
  const dir = path.resolve(env.mediaDir, String(tenantId));
  await upload(agent, id, Buffer.from('<svg onload=alert(1)></svg>')).expect(400);
  expect(readdirSync(dir)).toEqual([]);
  expect((await upload(agent, id, PNG).expect(200)).body.creative).toMatchObject({ format: 'image', hasMedia: true });
  expect((await upload(agent, id, MP4).expect(200)).body.creative.format).toBe('video');
  expect(readdirSync(dir)).toHaveLength(1);
  expect(queueMedia).toHaveBeenCalledTimes(2);
  expect(queuePublish).not.toHaveBeenCalled();
  await agent.delete(`/api/drafts/${id}`).expect(200);
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
});

test('before approval only the picture reaches Meta, and the preview creates nothing', async () => {
  const { agent } = await workspace();
  const id = await readyDraft(agent);
  await agent.get(`/api/drafts/${id}/preview`).expect(202);
  const calls = stubFetch([...metaRoutes(), ['/generatepreviews', { data: [{ body: '<iframe src="https://business.facebook.com/p"></iframe>' }] }]]);
  await prepareMedia(new Types.ObjectId(id));
  expect((await agent.get(`/api/drafts/${id}/preview`).expect(200)).body.url).toBe('https://business.facebook.com/p');
  expect(posts(calls)).toEqual(['adimages']);
  await publishDraft(new Types.ObjectId(id), 'meta');
  expect(posts(calls)).toEqual(['adimages']);
  expect((await metaOf(id)).status).toBe('draft');
});

test('approving publishes once, paused, and records who did it', async () => {
  const { agent, tenantId } = await workspace();
  const id = await readyDraft(agent);
  const calls = stubFetch(metaRoutes());
  const { body } = await agent.post(`/api/drafts/${id}/approve`).expect(202);
  expect(body).toMatchObject({ targets: [{ status: 'approved' }], approvedBy: 'Asha' });
  expect(queuePublish).toHaveBeenCalledTimes(1);
  await agent.post(`/api/drafts/${id}/approve`).expect(409);
  await agent.put(`/api/drafts/${id}`).send(budget(9000)).expect(409);
  await agent.delete(`/api/drafts/${id}`).expect(409);
  await upload(agent, id, PNG).expect(409);
  await Promise.all([publishDraft(new Types.ObjectId(id), 'meta'), publishDraft(new Types.ObjectId(id), 'meta')]);
  expect(posts(calls)).toEqual(['adimages', 'campaigns', 'adsets', 'adcreatives', 'ads']);
  const adset = calls.mock.calls.find(([u]) => String(u).endsWith('/adsets'))![1]!.body as FormData;
  expect(Object.fromEntries([...adset.entries()].filter(([k]) => ['status', 'daily_budget', 'start_time', 'end_time'].includes(k)))).toEqual({
    status: 'PAUSED', daily_budget: '50000',
    start_time: String(dayStart(ready.startDate, TZ).getTime() / 1000), end_time: String(dayStart(addDays(ready.endDate, 1), TZ).getTime() / 1000),
  });
  expect(await metaOf(id)).toMatchObject({ status: 'published', ids: { imageHash: 'h1', campaignId: '100', adsetId: '200', creativeId: '300', adId: '400' } });
  expect(await Activity.exists({ tenantId, actor: 'Asha', text: 'Approved and published the ad "Java batch – Hyderabad" on Meta (paused)' })).toBeTruthy();
});

test('a retry continues where it stopped instead of making a second campaign', async () => {
  const { agent } = await workspace();
  const id = await readyDraft(agent);
  let calls = stubFetch([['/adsets', { error: { code: 100, error_user_msg: 'The radius is not allowed.' } }, 400], ...metaRoutes()]);
  await agent.post(`/api/drafts/${id}/approve`).expect(202);
  await publishDraft(new Types.ObjectId(id), 'meta');
  expect(posts(calls)).toEqual(['adimages', 'campaigns', 'adsets']);
  expect((await agent.get(`/api/drafts/${id}`)).body.targets[0]).toMatchObject({ status: 'failed', error: 'Meta did not accept this. The radius is not allowed.' });
  jest.restoreAllMocks();
  calls = stubFetch(metaRoutes());
  await agent.post(`/api/drafts/${id}/approve`).expect(202);
  await publishDraft(new Types.ObjectId(id), 'meta');
  expect(posts(calls)).toEqual(['adsets', 'adcreatives', 'ads']);
  expect((await metaOf(id)).status).toBe('published');
});

test('a failed ad can be corrected, and only what changed is made again', async () => {
  const { agent } = await workspace();
  const id = await readyDraft(agent);
  const refused: [string, unknown, number] = ['/adcreatives', { error: { code: 100, error_user_msg: 'The text is not allowed.' } }, 400];
  const attempt = async (routes: [string, unknown, number?][]) => {
    jest.restoreAllMocks();
    const calls = stubFetch(routes);
    await agent.post(`/api/drafts/${id}/approve`).expect(202);
    await publishDraft(new Types.ObjectId(id), 'meta');
    return posts(calls);
  };
  expect(await attempt([refused, ...metaRoutes()])).toEqual(['adimages', 'campaigns', 'adsets', 'adcreatives']);
  // Saving without a change keeps the failure and its reason on the page.
  expect((await agent.put(`/api/drafts/${id}`).send(ready).expect(200)).body.targets[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/text/) });
  expect((await agent.put(`/api/drafts/${id}`).send({ creative: { primaryText: 'Better text' } }).expect(200)).body.targets[0]).toMatchObject({ status: 'draft', error: null });
  expect(await attempt([refused, ...metaRoutes()])).toEqual(['adcreatives']);
  await agent.put(`/api/drafts/${id}`).send(budget(600)).expect(200);
  expect(await attempt([refused, ...metaRoutes()])).toEqual(['adsets', 'adcreatives']);
  await upload(agent, id, PNG).expect(200);
  expect(await attempt(metaRoutes())).toEqual(['adimages', 'adcreatives', 'ads']);
  await agent.put(`/api/drafts/${id}`).send(budget(700)).expect(409);
});

test('a video is waited for before anything is created', async () => {
  const { agent } = await workspace();
  const id = await readyDraft(agent);
  await upload(agent, id, MP4).expect(200);
  const processing: [string, unknown] = ['/88?', { status: { video_status: 'processing' } }];
  const calls = stubFetch([processing, ['/advideos', { id: '88' }], ...metaRoutes()]);
  await agent.post(`/api/drafts/${id}/approve`).expect(202);
  let waits = 0;
  await publishDraft(new Types.ObjectId(id), 'meta', async () => {
    expect(posts(calls)).toEqual(['advideos']);
    if (++waits === 2) processing[1] = { status: { video_status: 'ready' }, picture: 'https://x.fbcdn.net/t.jpg' };
  });
  expect(posts(calls)).toEqual(['advideos', 'campaigns', 'adsets', 'adcreatives', 'ads']);
});

test('approval is refused with every reason, including the minimum budget and the monthly ceiling', async () => {
  const { agent, tenantId, account } = await workspace();
  stubFetch(metaRoutes());
  const empty = (await agent.post('/api/drafts').send({})).body.id;
  expect((await agent.post(`/api/drafts/${empty}/approve`).expect(400)).body.problems.length).toBeGreaterThan(6);
  const id = await readyDraft(agent, { ...budget(50), startDate: addDays(today, -2), creative: { ...ready.creative, headline: 'Join in [city]' } });
  const { problems } = (await agent.post(`/api/drafts/${id}/approve`).expect(400)).body;
  expect(problems).toEqual(['Fill in the parts in [square brackets].', 'The start date has passed. Choose today or later.', expect.stringMatching(/at least ₹94 a day/)]);

  // Dates in next month, so the result does not depend on the day the test runs.
  const next = addDays(`${today.slice(0, 7)}-28`, 4).slice(0, 7);
  const fix = { ...budget(500), startDate: `${next}-01`, endDate: `${next}-10`, creative: ready.creative };
  await agent.put(`/api/drafts/${id}`).send(fix).expect(200);
  await Tenant.updateOne({ _id: tenantId }, { performance: { monthlyBudget: 4999 } });
  expect((await agent.post(`/api/drafts/${id}/approve`).expect(400)).body.problems).toEqual([expect.stringMatching(/₹5,000 in 10 days .* ceiling of ₹4,999/)]);
  await Tenant.updateOne({ _id: tenantId }, { performance: { monthlyBudget: 5000 } });
  // This month's spend does not count against next month.
  await Metric.create({ tenantId, accountId: account._id, campaignId: '1', date: today, spendMicros: 4_000e6, impressions: 1, clicks: 1, results: 0, syncId: 's' });
  await agent.post(`/api/drafts/${id}/approve`).expect(202);
  const now = await readyDraft(agent, { startDate: today, endDate: addDays(today, 1), ...budget(1001) });
  const said = (await agent.post(`/api/drafts/${now}/approve`).expect(400)).body.problems;
  expect(said).toEqual([expect.stringMatching(/₹4,000 already spent/)]);
});

test('Meta’s review moves the ad, and a rejection raises one alert', async () => {
  const { tenantId, account, connection } = await workspace();
  const own = { accountId: account._id, connectionId: connection._id, status: 'published', publishedAt: new Date() };
  const [a, b, c, d] = await Promise.all(['401', '402', '403', '404'].map((adId) => new AdDraft({ tenantId, createdBy: 'A', name: `Ad ${adId}`, targets: { meta: { ...own, ids: { adId } } } }).save()));
  stubFetch([['/401?', { effective_status: 'DISAPPROVED', ad_review_feedback: { global: { Claims: 'Do not promise jobs.' } } }],
    ['/402?', { effective_status: 'PENDING_REVIEW' }], ['/403?', { effective_status: 'PAUSED' }], ['/404?', { error: { code: 100 } }, 400]]);
  await checkReviews(tenantId);
  await checkReviews(tenantId);
  const status = async (x: any) => (await metaOf(x._id)).status;
  expect([await status(a), await status(b), await status(c), await status(d)]).toEqual(['rejected', 'in_review', 'published', 'published']);
  expect(await Activity.countDocuments({ text: 'Meta rejected the ad "Ad 401"' })).toBe(1);
  const fresh = (await checkAlerts(tenantId)).filter((x) => x.kind === 'ad_rejected');
  expect(fresh).toEqual([expect.objectContaining({ title: 'Ad rejected: Ad 401', detail: 'Claims: Do not promise jobs.', urgent: true })]);
  await checkAlerts(tenantId);
  expect(await Alert.countDocuments({ kind: 'ad_rejected' })).toBe(1);
});

test('Pages, cities and forms are listed without giving away a token', async () => {
  const { agent } = await workspace();
  stubFetch([['/me/accounts', { data: [{ id: '55', name: 'CodeBegun', access_token: 'PAGE-TOKEN' }] }], ['/55/leadgen_forms', { data: [{ id: '77', name: 'Demo', status: 'ACTIVE' }] }],
    ['/search', { data: [{ key: '1', name: 'Hyderabad', region: 'Telangana', country_name: 'India' }] }]]);
  const pages = await agent.get('/api/publish/pages').expect(200);
  expect(pages.body).toEqual({ pages: [{ id: '55', name: 'CodeBegun' }] });
  expect(pages.text).not.toContain('TOKEN');
  expect((await agent.get('/api/publish/cities?q=Hyd')).body.cities[0].name).toBe('Hyderabad');
  expect((await agent.get('/api/publish/languages?q=Te')).body.languages).toEqual([{ key: 1, name: 'Hyderabad' }]);
  expect((await agent.get('/api/publish/forms?page=55')).body.forms).toEqual([{ id: '77', name: 'Demo' }]);
  await agent.get('/api/publish/forms?page=99').expect(400);
});

test('publishing that died with the server is shown as failed; lost access asks for a reconnect', async () => {
  const { agent, connection } = await workspace();
  const id = await readyDraft(agent);
  await AdDraft.updateOne({ _id: id }, { $set: { 'targets.meta.status': 'publishing', updatedAt: new Date(Date.now() - 3600_000) } }, { timestamps: false });
  expect((await agent.get('/api/drafts')).body.drafts[0].targets[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/Check Ads Manager/) });
  await AdDraft.updateOne({ _id: id }, { 'targets.meta.status': 'approved' });
  stubFetch([['/adimages', { error: { code: 190 } }, 401]]);
  await publishDraft(new Types.ObjectId(id), 'meta');
  expect((await metaOf(id)).status).toBe('failed');
  expect((await Connection.findById(connection._id))!.status).toBe('needs_reconnect');
});

test('several pincodes for Meta at once: the ones it does not know are named, and they are saved with the ad', async () => {
  const { agent, account } = await workspace();
  const calls = stubFetch([['/search', { data: { zips: { 'IN:500038': { key: 'IN:500038', type: 'zip', name: '500038', primary_city: 'Hyderabad', primary_city_id: 4, region: 'Telangana', region_id: 50, country_code: 'IN' } } } }]]);
  const { body } = await agent.get('/api/publish/pincodes').query({ account: String(account._id), codes: '500038,999999' }).expect(200);
  expect(body).toEqual({ cities: [expect.objectContaining({ key: 'IN:500038', kind: 'zip', city: 'Hyderabad', cityKey: '4', regionKey: '50' })], missing: ['999999'] });
  const asked = new URL(String(calls.mock.calls[0]![0])).searchParams;
  expect([asked.get('type'), asked.get('zips')]).toEqual(['adgeolocationmeta', '["IN:500038","IN:999999"]']);
  for (const codes of ['', 'Pune', Array.from({ length: 101 }, (_, i) => 500000 + i).join()]) await agent.get('/api/publish/pincodes').query({ account: String(account._id), codes }).expect(400);
  await agent.get('/api/publish/pincodes').query({ account: '6b0000000000000000000000', codes: '500038' }).expect(400);
  const id = (await agent.post('/api/drafts').send({}).expect(201)).body.id, pin = { key: 'IN:500038', name: '500038, Hyderabad', radius: null, kind: 'zip', country: 'IN', region: '50', city: '4' };
  expect((await agent.put(`/api/drafts/${id}`).send({ targeting: { cities: [pin] } }).expect(200)).body.targeting.cities).toEqual([pin]);
});

test('placements and details are searched, saved and checked before approval, with the ages Advantage+ takes', async () => {
  const { agent, account } = await workspace();
  const calls = stubFetch([account7, ['/targetingsearch', { data: [{ id: '600', name: 'Java', type: 'interests', audience_size_lower_bound: 1000, audience_size_upper_bound: 2000 }, { id: '3', name: 'IN', type: 'countries' }, { id: '700', name: 'Developer', type: 'work_positions' }] }]]);
  const { body } = await agent.get('/api/publish/details').query({ account: String(account._id), q: 'java' }).expect(200);
  expect(body.details).toEqual([{ id: '600', name: 'Java', kind: 'interests', least: 1000, most: 2000 }, { id: '700', name: 'Developer', kind: 'work_positions', least: null, most: null }]);
  expect(String(calls.mock.calls[0]![0])).toContain('/act_7/targetingsearch');
  const id = (await agent.post('/api/drafts').send({}).expect(201)).body.id, put = (targeting: object, code = 200) => agent.put(`/api/drafts/${id}`).send({ targeting }).expect(code);
  const where = { placements: ['facebook.story'], devices: 'mobile' }, who = { details: [{ id: '600', name: 'Java', kind: 'interests' }], education: [3] };
  expect((await put({ where, who, advantageAudience: true, ageMin: 20, ageMax: 30 })).body.targeting).toMatchObject({ where, who });
  const problems = async () => (await agent.post(`/api/drafts/${id}/approve`).expect(400)).body.problems.join(' ');
  expect(await problems()).toMatch(/With Advantage\+ audience.*18 to 25.*Stories on Facebook/);
  await put({ where: { placements: [], devices: 'all' }, ageMax: 65 });
  expect(await problems()).not.toMatch(/Advantage|Stories/);
  await put({ where: { placements: ['x'], devices: 'all' } }, 400);
});
