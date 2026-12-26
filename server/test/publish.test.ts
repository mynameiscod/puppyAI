import { clearDb, startDb, stopDb } from './setup';
import nock from 'nock';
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
import { checkReviews, publishDraft } from '../src/services/publish';
import { tokenContext } from '../src/services/sync';

/** The safety rules of ad creation, against a stand-in for Meta that refuses every call it was not told about. */
const app = createApp();
const HOST = 'https://graph.facebook.com';
const TZ = 'Asia/Kolkata';
const today = todayIn(TZ);
beforeAll(async () => { await startDb(); nock.disableNetConnect(); nock.enableNetConnect(/127\.0\.0\.1|localhost/); });
afterAll(async () => { nock.cleanAll(); nock.enableNetConnect(); nock.restore(); await stopDb(); });
afterEach(async () => { nock.cleanAll(); (queuePublish as jest.Mock).mockClear(); await clearDb(); });

type Sent = { path: string; fields: Record<string, string>; token: string };
/** Answers a POST once or more, and keeps what was sent. */
function onPost(edge: string, answer: object, status = 200): Sent[] {
  const sent: Sent[] = [];
  nock(HOST).persist().post(new RegExp(`/act_7/${edge}$`)).reply(async (req: Request) => {
    const fields = Object.fromEntries([...await req.formData()].map(([k, v]) => [k, String(v)]));
    sent.push({ path: req.url, fields, token: String(req.headers.get('authorization')) });
    return [status, answer] as any;
  });
  return sent;
}
const onAccount = (min = 9322) => nock(HOST).persist().get(/\/act_7$/).query(true).reply(200, { currency: 'INR', min_daily_budget: min });
const allPosts = () => ({
  image: onPost('adimages', { images: { a: { hash: 'h1' } } }), campaign: onPost('campaigns', { id: '100' }),
  adset: onPost('adsets', { id: '200' }), ad: onPost('ads', { id: '400' }),
});

async function sessionOf(role: 'owner' | 'viewer', tenantId: Types.ObjectId, platformAdmin = false) {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role, platformAdmin });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
async function workspace(performance: object | null = null) {
  const tenantId = (await Tenant.create({ name: 'CB', performance }))._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: '900', login: 'Asha', status: 'connected', canPublish: true, connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: 'USER-TOKEN' }), tokenContext({ tenantId, network: 'meta' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '7', name: 'Main', currency: 'INR', timezone: TZ });
  return { tenantId, connection, account, owner: await sessionOf('owner', tenantId, true) };
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const upload = (agent: any, id: string, file: Buffer) => agent.post(`/api/drafts/${id}/media`).set('Content-Type', 'application/octet-stream').send(file);
async function readyDraft(agent: any, over: object = {}): Promise<string> {
  const { id } = (await agent.post('/api/drafts').send({}).expect(201)).body;
  await agent.put(`/api/drafts/${id}`).send({
    name: 'Java batch', targets: { meta: { pageId: '55', pageName: 'CodeBegun', leadFormId: '77', dailyBudget: 500 } }, objective: 'leads', startDate: addDays(today, 1), endDate: addDays(today, 3),
    targeting: { cities: [{ key: '1035921', name: 'Hyderabad', radius: 25 }], ageMin: 20, ageMax: 30, genders: 'men', languages: [{ key: 46, name: 'Hindi' }], advantageAudience: false },
    creative: { primaryText: 'Learn Java', headline: 'New batch', description: 'Free demo', cta: 'APPLY_NOW' }, ...over,
  }).expect(200);
  await upload(agent, id, PNG).expect(200);
  return id;
}
const approve = (agent: any, id: string) => agent.post(`/api/drafts/${id}/approve`);
const publish = (id: string) => publishDraft(new Types.ObjectId(id), 'meta');
const budget = (dailyBudget: number) => ({ targets: { meta: { pageId: '55', leadFormId: '77', dailyBudget } } });
const metaOf = async (id: unknown) => (await AdDraft.findById(id as string))!.toObject().targets!.meta!;

test('each call to Meta sends the right fields, and everything is PAUSED', async () => {
  const { owner } = await workspace();
  const id = await readyDraft(owner);
  onAccount();
  const sent = allPosts(), creative = onPost('adcreatives', { id: '300' });
  await approve(owner, id).expect(202);
  await publish(id);
  expect(await metaOf(id)).toMatchObject({ status: 'published', error: null });

  expect(sent.image[0]!.fields.bytes).toBe(PNG.toString('base64'));
  expect(sent.campaign[0]!.fields).toMatchObject({ name: 'Java batch', objective: 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: '[]', is_adset_budget_sharing_enabled: 'false' });
  const { targeting, ...adset } = sent.adset[0]!.fields;
  expect(adset).toMatchObject({ campaign_id: '100', daily_budget: '50000', billing_event: 'IMPRESSIONS', optimization_goal: 'LEAD_GENERATION',
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP', promoted_object: '{"page_id":"55"}', status: 'PAUSED' });
  expect(JSON.parse(targeting!)).toEqual({ geo_locations: { cities: [{ key: '1035921', radius: 25, distance_unit: 'kilometer' }] },
    age_min: 20, age_max: 30, genders: [1], locales: [46], targeting_automation: { advantage_audience: 0 } });
  expect(JSON.parse(creative[0]!.fields.object_story_spec!)).toMatchObject({ page_id: '55', link_data: {
    message: 'Learn Java', name: 'New batch', description: 'Free demo', image_hash: 'h1', call_to_action: { type: 'APPLY_NOW', value: { lead_gen_form_id: '77' } } } });
  expect(sent.ad[0]!.fields).toMatchObject({ adset_id: '200', creative: '{"creative_id":"300"}', status: 'PAUSED' });
  for (const call of [...Object.values(sent), creative].flat()) {
    expect(call.fields.status ?? 'PAUSED').toBe('PAUSED');
    expect(call.token).toBe('Bearer USER-TOKEN');
    expect(call.fields.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
    expect(call.path).not.toContain('TOKEN');
  }
});

test('a failure at the creative, then a retry, makes no second campaign', async () => {
  const { owner } = await workspace();
  const id = await readyDraft(owner);
  onAccount();
  const first = allPosts(), refused = onPost('adcreatives', { error: { code: 100, error_user_msg: 'The text is not allowed.' } }, 400);
  await approve(owner, id).expect(202);
  await publish(id);
  expect([first.campaign, first.adset, refused, first.ad].map((x) => x.length)).toEqual([1, 1, 1, 0]);
  expect(await metaOf(id)).toMatchObject({ status: 'failed', ids: { campaignId: '100', adsetId: '200' } });
  nock.cleanAll();
  onAccount();
  const second = allPosts(), creative = onPost('adcreatives', { id: '300' });
  await approve(owner, id).expect(202);
  await publish(id);
  expect([second.image, second.campaign, second.adset, creative, second.ad].map((x) => x.length)).toEqual([0, 0, 0, 1, 1]);
  expect(second.ad[0]!.fields.adset_id).toBe('200');
});

test('a budget below the minimum, over the ceiling or over the daily limit is refused', async () => {
  onAccount();
  const { owner, tenantId } = await workspace({ monthlyBudget: 1000 });
  const problems = async (id: string) => (await approve(owner, id).expect(400)).body.problems;
  expect(await problems(await readyDraft(owner, budget(93)))).toEqual([expect.stringMatching(/too low.*₹94/)]);
  // One day is enough to pass the ceiling, whatever day of the month this runs on.
  expect(await problems(await readyDraft(owner, budget(1001)))).toEqual([expect.stringMatching(/monthly ceiling of ₹1,000/)]);
  await Tenant.updateOne({ _id: tenantId }, { performance: null });
  expect(await problems(await readyDraft(owner, budget(5001)))).toEqual([expect.stringMatching(/limit of ₹5,000 a day/)]);
  expect(queuePublish).not.toHaveBeenCalled();
});

test('the daily limit adds up all ads from Puppy that could still spend', async () => {
  onAccount();
  const { owner, tenantId, account, connection } = await workspace({ dailyBudgetLimit: 1000 });
  const own = { accountId: account._id, connectionId: connection._id, status: 'published', dailyBudget: 600 };
  const [running] = await Promise.all([{}, { endsOn: addDays(today, -1) }, { removedAt: new Date() }, { status: 'draft' }].map((x) => new AdDraft({ tenantId, createdBy: 'A', targets: { meta: { ...own, ids: { adId: '401' }, ...x } } }).save()));
  const id = await readyDraft(owner);
  expect((await approve(owner, id).expect(400)).body.problems).toEqual([expect.stringMatching(/₹500 a day is above your limit of ₹1,000 a day.*1 other ad takes ₹600/)]);
  // Deleting the other ad at Meta makes room again.
  nock(HOST).get(/\/401$/).query(true).reply(200, { effective_status: 'DELETED' });
  await checkReviews(tenantId);
  expect((await metaOf(running!._id)).removedAt).toBeTruthy();
  await approve(owner, id).expect(202);
  // Two at once: each fits alone, but not both.
  const pair = [await readyDraft(owner, budget(300)), await readyDraft(owner, budget(300))];
  await Promise.all(pair.map((x) => approve(owner, x)));
  const total = (await AdDraft.find({ tenantId, 'targets.meta.status': 'approved' })).reduce((t, d) => t + d.targets!.meta!.dailyBudget, 0);
  expect(total).toBeLessThanOrEqual(1000);
});

test('the owner sets the daily limit; an older page that does not send it keeps it', async () => {
  const { owner, tenantId } = await workspace();
  const body = { monthlyBudget: null, alerts: {}, spikePercent: 50, minSpend: 500, channels: { email: false, emails: [] } };
  const saved = async () => (await Tenant.findById(tenantId))!.performance as any;
  await owner.put('/api/performance/settings').send(body).expect(200);
  expect(await saved()).not.toHaveProperty('dailyBudgetLimit');
  await owner.put('/api/performance/settings').send({ ...body, dailyBudgetLimit: 2000 }).expect(200);
  await owner.put('/api/performance/settings').send(body).expect(200);
  expect((await saved()).dailyBudgetLimit).toBe(2000);
  await owner.put('/api/performance/settings').send({ ...body, dailyBudgetLimit: null }).expect(200);
  expect((await saved()).dailyBudgetLimit).toBeNull();
  await owner.put('/api/performance/settings').send({ ...body, dailyBudgetLimit: -5 }).expect(400);
});

test('a viewer cannot create, change, upload, approve or delete', async () => {
  const { owner, tenantId } = await workspace();
  const id = await readyDraft(owner);
  const viewer = await sessionOf('viewer', tenantId);
  await viewer.post('/api/drafts').send({}).expect(403);
  await viewer.put(`/api/drafts/${id}`).send(budget(100)).expect(403);
  await upload(viewer, id, PNG).expect(403);
  await approve(viewer, id).expect(403);
  await viewer.delete(`/api/drafts/${id}`).expect(403);
  await viewer.post('/api/connections/meta/publish/start').send({}).expect(403);
  expect(await metaOf(id)).toMatchObject({ status: 'draft', dailyBudget: 500 });
  expect(queuePublish).not.toHaveBeenCalled();
});

test('sample data can never publish, even if its records are changed', async () => {
  const { owner, connection, account } = await workspace();
  const id = await readyDraft(owner);
  await Connection.updateOne({ _id: connection._id }, { isDemo: true });
  await Account.updateOne({ _id: account._id }, { isDemo: true });
  expect((await approve(owner, id).expect(400)).body.problems).toEqual(['That Meta ad account is no longer connected. Choose another one.']);
  await AdDraft.updateOne({ _id: id }, { 'targets.meta.status': 'approved' });
  // No call to Meta is allowed here, so any would show up as a different error.
  await publish(id);
  expect(await metaOf(id)).toMatchObject({ status: 'failed', error: 'That Meta ad account is no longer connected. Choose another one.' });
});

test('only JPG, PNG and MP4 are taken, whatever the file is called, and never above the size limit', async () => {
  const { owner } = await workspace();
  const { id } = (await owner.post('/api/drafts').send({})).body;
  const boxed = (kind: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${kind}`), Buffer.alloc(40)]);
  for (const bad of [boxed('heic'), boxed('avif'), boxed('qt  '), Buffer.from('GIF89a'.padEnd(60)), Buffer.from('%PDF-1.7'.padEnd(60)), Buffer.from('x')]) await upload(owner, id, bad).expect(400);
  await upload(owner, id, Buffer.concat([PNG, Buffer.alloc(30 * 1024 * 1024)])).expect(413);
  await upload(owner, id, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)])).expect(200);
  expect((await upload(owner, id, boxed('isom')).expect(200)).body.creative.format).toBe('video');
});

test('a rejection by Meta raises an ad_rejected alert with the reason', async () => {
  const { tenantId, account, connection } = await workspace();
  await AdDraft.create({ tenantId, createdBy: 'A', name: 'Java batch', targets: { meta: { accountId: account._id, connectionId: connection._id, status: 'published', publishedAt: new Date(), ids: { adId: '400' } } } });
  nock(HOST).get(/\/400$/).query(true).reply(200, { effective_status: 'DISAPPROVED', ad_review_feedback: { global: { Claims: 'Do not promise jobs.' } } });
  await checkReviews(tenantId);
  await checkAlerts(tenantId);
  expect((await Alert.find({ tenantId, kind: 'ad_rejected' }).lean())).toEqual([expect.objectContaining({ title: 'Ad rejected: Java batch', detail: 'Claims: Do not promise jobs.', urgent: true })]);
});

test('the sign-in saves the permissions Meta granted, sets canPublish from them, and keeps the token sealed', async () => {
  const { owner, connection } = await workspace();
  await Connection.updateOne({ _id: connection._id }, { canPublish: false });
  const signInWith = async (granted: string[]) => {
    nock.cleanAll();
    nock(HOST).persist().get(/oauth\/access_token/).query(true).reply(200, { access_token: 'NEW-TOKEN', expires_in: 5_000_000 });
    nock(HOST).get(/\/me$/).query(true).reply(200, { id: '900', name: 'Asha' });
    nock(HOST).get(/\/me\/permissions$/).query(true).reply(200, { data: [...granted.map((permission) => ({ permission, status: 'granted' })), { permission: 'email', status: 'declined' }] });
    const { url } = (await owner.post('/api/connections/meta/publish/start').send({ connectionId: String(connection._id) }).expect(200)).body;
    await owner.get(`/api/oauth/meta/callback?code=abc&state=${new URL(url).searchParams.get('state')}`).expect(303);
    return (await Connection.findById(connection._id).select('+sealedToken'))!;
  };
  for (const [granted, on] of [[['ads_read', 'ads_management'], false], [['ads_read', 'pages_show_list'], false], [['ads_read', 'ads_management', 'pages_show_list'], true]] as const) {
    const saved = await signInWith([...granted]);
    expect([[...saved.grantedScopes], saved.canPublish]).toEqual([granted, on]);
    expect(saved.sealedToken).not.toContain('NEW-TOKEN');
  }
  expect(await Connection.countDocuments()).toBe(1);
  expect((await owner.get('/api/connections')).text).not.toMatch(/TOKEN|sealed/);
});
