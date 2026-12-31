import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queuePublish: jest.fn(async () => undefined), queueMedia: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, Activity, AdDraft, AdMetric, Connection, Metric, Tenant, User } from '../src/models';
import { reviewNote } from '../src/providers/openai-publish';
import { seal } from '../src/services/crypto';
import { addDays, dayStart, todayIn } from '../src/services/dates';
import { checkReviews, publishDraft } from '../src/services/publish';
import { tokenContext } from '../src/services/sync';

/** Creating and editing ChatGPT ads, against a stand-in for OpenAI that refuses every call it was not told about. */
const app = createApp();
const TZ = 'Asia/Kolkata', today = todayIn(TZ), KEY = 'sk-ads-manage-0123456789';
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

type Sent = { path: string; body: any; idem: string | null };
const PREFIX: Record<string, string> = { campaigns: 'cmpn', ad_groups: 'adgrp', ads: 'ad' };
function fakeOpenai(things: Record<string, any> = {}) {
  const sent: Sent[] = [], refuse: Record<string, [number, object] | undefined> = {};
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input)), path = url.pathname.replace('/v1', ''), headers = new Headers(init?.headers);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.host !== 'api.ads.openai.com' || headers.get('authorization') !== `Bearer ${KEY}`) throw new Error(`Unexpected request: ${url}`);
    const [, kind, id, verb] = path.split('/');
    if (init?.method === 'POST') {
      const body = init.body instanceof FormData ? init.body.get('file') : init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ path, body, idem: headers.get('idempotency-key') });
      const no = refuse[path];
      if (no) return json(no[1], no[0]);
      if (path === '/upload') return json({ file_id: `file_${sent.length}` });
      if (kind && PREFIX[kind] && !id) { const made = `${PREFIX[kind]}_9`; things[made] = { ...body }; return json({ id: made, ...body }); }
      if (id && things[id] && verb === 'preview') return json({ data: [{ body: '<iframe src="https://ads.openai.com/previews/p1?token=a&amp;b=1" width="390" height="320"></iframe>' }] });
      if (id && things[id] && (verb === 'pause' || verb === 'activate')) { things[id].status = verb === 'pause' ? 'paused' : 'active'; return json({ id, ...things[id] }); }
      if (id && things[id] && !verb) { Object.assign(things[id], body); return json({ id, ...things[id] }); }
    } else {
      if (path === '/geo_lookup/search' && /^\d+$/.test(url.searchParams.get('q')!)) return json({ results: url.searchParams.get('q') === '500038' ? [{ id: '1', name: '500038', canonical_name: '500038, Elsewhere', country_code: 'XX' }, { id: '9808322', name: '500038', canonical_name: '500038, Hyderabad, TS, India', country_code: 'IN' }] : [{ id: '2', name: '5000389', country_code: 'IN' }] });
      if (path === '/geo_lookup/search') return json({ query: '', count: 1, results: [{ id: '2000254', name: 'Telangana', canonical_name: 'Telangana, India', type: 'region' }] });
      if (path === '/conversions/event_settings') return json({ data: [{ id: 'ces_1', name: 'Lead form', event_type: 'lead', custom_event_name: null, archived: false }, { id: 'ces_2', name: 'Old', event_type: 'lead', archived: true }, { id: 'ces_3', name: 'Own', event_type: 'custom', custom_event_name: 'x', archived: false }], has_more: false });
      if (kind === 'ad_groups' && !id) return json({ data: Object.entries(things).filter(([k]) => k.startsWith('adgrp')).map(([k, v]) => ({ id: k, ...v })), has_more: false });
      if (id && things[id]) return json({ id, ...things[id] });
    }
    throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
  });
  return { sent, refuse, things };
}

async function sessionOf(tenantId: Types.ObjectId, role: 'owner' | 'viewer' = 'owner', platformAdmin = true) {
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role, platformAdmin });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
async function workspace({ canPublish = true, performance = null as object | null } = {}) {
  const tenantId = (await Tenant.create({ name: 'CB', performance }))._id;
  const connection = await Connection.create({ tenantId, network: 'openai', externalUserId: 'adacct_1', login: 'CodeBegun', status: 'connected', canPublish, canControl: canPublish, connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: KEY }), tokenContext({ tenantId, network: 'openai' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'openai', externalId: 'adacct_1', name: 'CodeBegun', currency: 'INR', timezone: TZ });
  return { tenantId, connection, account, agent: await sessionOf(tenantId), key: (id: string) => `${account._id}:${id}` };
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const PART = { dailyBudget: 800, title: 'Java batch in Hyderabad', body: 'Live classes with projects.', link: 'https://codebegun.com/java', places: [{ id: '2000254', name: 'Telangana, India' }], hints: ['Learning Java after a degree'] };
async function draft(agent: any, part: object = {}, rest: object = {}) {
  const made = (await agent.post('/api/drafts').send({}).expect(201)).body;
  await agent.put(`/api/drafts/${made.id}`).send({ name: 'Java & SQL', startDate: addDays(today, 1), endDate: addDays(today, 10), targets: { openai: { ...PART, ...part } }, ...rest }).expect(200);
  await agent.post(`/api/drafts/${made.id}/media`).set('Content-Type', 'application/octet-stream').send(PNG).expect(200);
  return made.id as string;
}
const approve = (agent: any, id: string) => agent.post(`/api/drafts/${id}/approve`);
const run = (id: string) => publishDraft(new Types.ObjectId(id), 'openai');
const part = async (id: string) => (await AdDraft.findById(id))!.toObject().targets!.openai!;
const problems = async (agent: any, id: string) => (await approve(agent, id).expect(400)).body.problems;

test('with only a ChatGPT key a new ad starts there, and is created whole and paused', async () => {
  const { agent } = await workspace();
  const { sent } = fakeOpenai();
  const id = await draft(agent);
  expect((await AdDraft.findById(id))!.toObject().targets).toEqual({ openai: expect.objectContaining({ title: PART.title }) });
  await approve(agent, id).expect(202);
  await run(id);
  expect(sent.map((s) => s.path)).toEqual(['/upload', '/campaigns', '/ad_groups', '/ads']);
  expect((sent[0]!.body as File).type).toBe('image/png');
  expect(sent[1]!.body).toEqual({
    name: 'Java & SQL', status: 'paused', bidding_type: 'clicks', budget: { daily_spend_limit_micros: 800_000_000 }, targeting: { locations: { include: [{ id: '2000254' }] } },
    start_time: dayStart(addDays(today, 1), TZ).getTime() / 1000, end_time: dayStart(addDays(today, 11), TZ).getTime() / 1000,
    landing_page_configuration: { query_string_template: 'utm_source=openai&utm_medium=paid&utm_campaign=Java%20%26%20SQL&utm_id={campaign_id}&utm_content={ad_id}' },
  });
  expect(sent[2]!.body).toEqual({ campaign_id: 'cmpn_9', name: 'Java & SQL', status: 'paused', context_hints: PART.hints, bidding_config: { billing_event_type: 'click', strategy: 'maximize_clicks' } });
  expect(sent[3]!.body).toEqual({ ad_group_id: 'adgrp_9', name: 'Java & SQL', status: 'paused', creative: { type: 'chat_card', title: PART.title, body: PART.body, target_url: PART.link, file_id: 'file_1' } });
  expect(sent.slice(1).every((s) => /^[a-f0-9]{64}$/.test(s.idem!))).toBe(true);
  expect(await part(id)).toMatchObject({ status: 'published', ids: { fileId: 'file_1', campaignId: 'cmpn_9', adsetId: 'adgrp_9', adId: 'ad_9' } });
  expect((await agent.get(`/api/drafts/${id}/preview?network=openai`).expect(200)).body).toEqual({ url: 'https://ads.openai.com/previews/p1?token=a&b=1', width: 390, height: 320 });
});

test('it can aim for a conversion at an average cost, and leaves the owner’s own tags alone', async () => {
  const { agent, account } = await workspace();
  const { sent } = fakeOpenai();
  expect((await agent.get(`/api/publish/goals?account=${account._id}`).expect(200)).body).toEqual({ goals: [{ id: 'ces_1', name: 'Lead form' }] });
  expect((await agent.get(`/api/publish/places?account=${account._id}&q=tel`).expect(200)).body).toEqual({ places: [{ id: '2000254', name: 'Telangana, India' }] });
  // Only the exact code in the account's own country counts.
  expect((await agent.get(`/api/publish/pincodes?account=${account._id}&codes=500038,500039`).expect(200)).body).toEqual({ places: [{ id: '9808322', name: '500038, Hyderabad, TS, India' }], missing: ['500039'] });
  const id = await draft(agent, { goalId: 'ces_1', goalName: 'Lead form', bid: 120.5, link: 'https://codebegun.com/java?utm_source=x' });
  await approve(agent, id).expect(202);
  await run(id);
  expect(sent[1]!.body).toMatchObject({ bidding_type: 'conversions', conversion_event_setting_ids: ['ces_1'] });
  expect(sent[1]!.body).not.toHaveProperty('landing_page_configuration');
  expect(sent[2]!.body.bidding_config).toEqual({ billing_event_type: 'click', strategy: 'target_cpa', target_micros: 120_500_000 });
});

test('everything missing is listed, and what only Meta needs is not', async () => {
  const { agent } = await workspace();
  fakeOpenai();
  const { id } = (await agent.post('/api/drafts').send({}).expect(201)).body;
  await agent.put(`/api/drafts/${id}`).send({ name: 'Java', startDate: today, targets: { openai: { dailyBudget: 500 } } }).expect(200);
  expect(await problems(agent, id)).toEqual(['Add a picture.', 'Write a title of at least 3 letters.', 'Write the text under the title.', expect.stringMatching(/^Add the website address/), 'Choose at least one place where the ad shows.']);
  for (const bad of [{ title: 'x'.repeat(51) }, { body: 'x'.repeat(101) }, { places: [{ id: 'abc', name: 'x' }] }, { bid: -1 }, { hints: ['x'.repeat(201)] }]) await agent.put(`/api/drafts/${id}`).send({ targets: { openai: bad } }).expect(400);
  const other = await draft(agent, { title: 'Java in [city]' });
  expect(await problems(agent, other)).toEqual(['Fill in the parts in [square brackets].']);
  await AdDraft.updateOne({ _id: other }, { 'creative.format': 'video', 'creative.mediaFile': 'a.mp4', 'targets.openai.title': 'Java' });
  expect(await problems(agent, other)).toEqual([expect.stringMatching(/a picture, not a video/)]);
});

test('a budget below OpenAI’s minimum shows the amount it asks for, and a retry continues without copies', async () => {
  const { agent } = await workspace();
  const { sent, refuse } = fakeOpenai();
  const id = await draft(agent, { dailyBudget: 100 });
  refuse['/campaigns'] = [400, { error: { code: 'invalid_budget', message: 'Daily budget must be at least ₹725. See https://help.openai.com/x' } }];
  await approve(agent, id).expect(202);
  await run(id);
  expect(await part(id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/must be at least ₹725/) });
  delete refuse['/campaigns'];
  refuse['/ads'] = [503, {}];
  await agent.put(`/api/drafts/${id}`).send({ targets: { openai: { dailyBudget: 800 } } }).expect(200);
  await approve(agent, id).expect(202);
  await run(id);
  expect(await part(id)).toMatchObject({ status: 'failed', error: expect.stringMatching(/busy|temporary/i), ids: { campaignId: 'cmpn_9', adsetId: 'adgrp_9' } });
  delete refuse['/ads'];
  await approve(agent, id).expect(202);
  await run(id);
  expect(sent.map((s) => s.path)).toEqual(['/upload', '/campaigns', '/campaigns', '/ad_groups', '/ads', '/ads']);
  // The same request carries the same key, so OpenAI never makes a second ad. A changed one does not.
  expect(sent[4]!.idem).toBe(sent[5]!.idem);
  expect(sent[1]!.idem).not.toBe(sent[2]!.idem);
});

test('a read-only key creates nothing and says what to do', async () => {
  const { agent } = await workspace();
  const { sent, refuse } = fakeOpenai();
  refuse['/upload'] = [403, { error: { message: 'no' } }];
  const id = await draft(agent);
  await approve(agent, id).expect(202);
  await run(id);
  expect(sent.map((s) => s.path)).toEqual(['/upload']);
  expect((await part(id)).error).toMatch(/may be read-only/);
});

test('creating and editing need the owner’s switch, which also turns on pausing', async () => {
  const { agent, connection, tenantId, key } = await workspace({ canPublish: false });
  fakeOpenai({ cmpn_9: { name: 'C', status: 'paused' } });
  await Metric.create({ tenantId, accountId: key('').slice(0, 24), campaignId: 'cmpn_9', campaignName: 'C', date: today, impressions: 1, clicks: 1, results: 0, spendMicros: 1, syncId: 'x' });
  expect((await agent.get('/api/ad-control/edit').query({ level: 'campaign', key: key('cmpn_9') }).expect(400)).body.error).toMatch(/Turn on ad creation and editing/);
  const turn = (who: any, on: boolean) => who.post('/api/connections/openai/publish').send({ connectionId: String(connection._id), on });
  await turn(await sessionOf(tenantId, 'viewer'), true).expect(403);
  await turn(await sessionOf(tenantId, 'owner', false), true).expect(403);
  await turn(agent, true).expect(200);
  expect(await Connection.findById(connection._id)).toMatchObject({ canPublish: true, canControl: true });
  await agent.get('/api/ad-control/edit').query({ level: 'campaign', key: key('cmpn_9') }).expect(200);
  await turn(agent, false).expect(200);
  expect(await Connection.findById(connection._id)).toMatchObject({ canPublish: false, canControl: true });
  expect((await Activity.find()).map((a) => a.text)).toEqual([expect.stringMatching(/Turned on ad creation and editing/), expect.stringMatching(/Turned off/)]);
});

test('reviews are read, and an approved ad under a paused campaign is not called running', async () => {
  const { agent, tenantId } = await workspace();
  const { things } = fakeOpenai();
  const id = await draft(agent);
  await approve(agent, id).expect(202);
  await run(id);
  const after = async (o: object) => { Object.assign(things.ad_9, o); await checkReviews(tenantId); return part(id); };
  expect((await after({ review_status: 'in_review' })).status).toBe('in_review');
  expect((await after({ status: 'active', review_status: 'approved', serving_issues: [{ code: 'campaign_not_active' }] })).status).toBe('published');
  expect((await after({ serving_issues: [] })).status).toBe('active');
  expect(await after({ review_status: 'rejected', review: { status: 'rejected', reason: 'crawler_403' } })).toMatchObject({ status: 'rejected', reviewNote: expect.stringMatching(/error 403/) });
  expect((await after({ status: 'archived' })).removedAt).toBeInstanceOf(Date);
  expect([reviewNote('robots_txt'), reviewNote('Misleading claim'), reviewNote(null)]).toEqual([expect.stringMatching(/blocks/), 'Misleading claim', null]);
});

const LIVE = () => ({
  cmpn_1: { name: 'Java', status: 'active', budget: { daily_spend_limit_micros: 725_000_000 }, end_time: null,
    targeting: { locations: { countries: ['IN'], include: [{ id: '2000223', name: 'Andhra Pradesh', type: 'region', country_code: 'IN', region_code: null }] }, platforms: { included: ['web'] }, excluded_locations: { include: [{ id: '5', name: 'X', type: 'region', country_code: 'IN', region_code: null }] } } },
  adgrp_1: { name: 'Group', status: 'active', context_hints: ['Java'], bidding_config: { billing_event_type: 'click', strategy: 'automated_bid', target_strategy: 'target_cpc', target_micros: 20_000_000 } },
  ad_1: { name: 'Ad one', status: 'active', creative: { type: 'chat_card', title: 'Old title', body: 'Old text', target_url: 'https://a.in/x', file_id: 'file_old', image_crop: { x: 0, y: 0, width: 1, height: 1 }, image_url: 'https://x' } },
});
async function live(over: Record<string, any> = {}, opts = {}) {
  const w = await workspace(opts), base = { tenantId: w.tenantId, accountId: w.account._id, campaignId: 'cmpn_1', campaignName: 'Java', impressions: 1, clicks: 1, results: 0, spendMicros: 1, syncId: 'x' };
  for (const n of [2, 1]) await Metric.create({ ...base, date: addDays(today, -n), campaignStatus: 'active' });
  await AdMetric.create({ ...base, date: addDays(today, -1), adsetId: 'adgrp_1', adsetName: 'Group', adsetStatus: 'active', adId: 'ad_1', adName: 'Ad one', adStatus: 'active' });
  const things: Record<string, any> = LIVE();
  for (const [k, v] of Object.entries(over)) Object.assign(things[k], v);
  const fake = fakeOpenai(things);
  const look = async (level: string, id: string) => (await w.agent.get('/api/ad-control/edit').query({ level, key: w.key(id) }).expect(200)).body;
  const save = async (level: string, id: string, changes: object, more: object = {}) => w.agent.put('/api/ad-control/edit').send({ level, key: w.key(id), rev: (await look(level, id)).rev, changes, ...more });
  return { ...w, ...fake, look, save };
}

test('editing a campaign sends only what changed and keeps the rest of its targeting', async () => {
  const { look, save, sent, tenantId, agent } = await live();
  expect(await look('campaign', 'cmpn_1')).toMatchObject({ name: 'Java', dailyBudget: 725, totalBudget: null, endDate: null, state: 'on', bid: null, card: null, places: [{ id: 'country:IN', name: 'India' }, { id: '2000223', name: 'Andhra Pradesh' }] });
  const end = addDays(today, 5);
  expect((await save('campaign', 'cmpn_1', { name: 'Java 2', dailyBudget: 900, endDate: end, places: [{ id: 'country:IN', name: 'India' }, { id: '2000254', name: 'Telangana, India' }] })).body).toEqual({ ok: true, review: false });
  expect(sent).toEqual([{ path: '/campaigns/cmpn_1', idem: null, body: {
    name: 'Java 2', budget: { daily_spend_limit_micros: 900_000_000 }, end_time: dayStart(addDays(end, 1), TZ).getTime() / 1000,
    targeting: { platforms: { included: ['web'] }, excluded_locations: { include: [{ id: '5' }] }, locations: { countries: ['IN'], include: [{ id: '2000254' }] } } } }]);
  expect((await look('campaign', 'cmpn_1')).endDate).toBe(end);
  // Leads that came with the old name still find their campaign.
  expect((await Metric.find({ tenantId }).sort({ date: 1 })).map((m) => m.campaignName)).toEqual(['Java', 'Java 2']);
  expect((await agent.get('/api/ads?days=7')).body.ads[0]).toMatchObject({ campaign: 'Java 2', canEdit: true });
  expect((await Activity.find())[0]!.text).toMatch(/^Changed the campaign "Java" on ChatGPT Ads: name to "Java 2"; daily budget from ₹725 to ₹900; last day to .*; places to India, Telangana/);
});

test('editing an ad group replaces the topics and keeps the kind of bid', async () => {
  const { save, sent, look } = await live();
  expect((await look('adset', 'adgrp_1')).bid).toEqual({ amount: 20, kind: 'click', fixed: false });
  await save('adset', 'adgrp_1', { hints: ['Java', 'Spring'], bid: 25 });
  expect(sent[0]!.body).toEqual({ context_hints: ['Java', 'Spring'], bidding_config: { billing_event_type: 'click', strategy: 'target_cpc', target_micros: 25_000_000 } });
  jest.restoreAllMocks(); await clearDb();
  const views = await live({ adgrp_1: { bidding_config: { billing_event_type: 'impression', strategy: 'fixed_bid', max_bid_micros: 60_000 } } });
  expect((await views.look('adset', 'adgrp_1')).bid).toEqual({ amount: 60, kind: 'thousand', fixed: true });
  await views.save('adset', 'adgrp_1', { bid: 90 });
  expect(views.sent[0]!.body).toEqual({ bidding_config: { billing_event_type: 'impression', max_bid_micros: 90_000 } });
  jest.restoreAllMocks(); await clearDb();
  const auto = await live({ adgrp_1: { bidding_config: { billing_event_type: 'click', strategy: 'maximize_clicks' } } });
  expect((await auto.save('adset', 'adgrp_1', { bid: 5 })).status).toBe(400);
  expect(auto.sent).toEqual([]);
});

test('editing an ad sends the whole card, keeps its picture, and says a new review starts', async () => {
  const { save, sent, agent, account } = await live();
  expect((await save('ad', 'ad_1', { title: 'New title' })).body).toEqual({ ok: true, review: true });
  expect(sent[0]!.body).toEqual({ creative: { type: 'chat_card', title: 'New title', body: 'Old text', target_url: 'https://a.in/x', file_id: 'file_old', image_crop: { x: 0, y: 0, width: 1, height: 1 } } });
  const { fileId } = (await agent.post(`/api/drafts/picture?account=${account._id}`).set('Content-Type', 'application/octet-stream').send(PNG).expect(200)).body;
  await agent.post(`/api/drafts/picture?account=${account._id}`).set('Content-Type', 'application/octet-stream').send(Buffer.from('not a picture at all')).expect(400);
  await save('ad', 'ad_1', { fileId });
  expect(sent.at(-1)!.body.creative).toEqual({ type: 'chat_card', title: 'New title', body: 'Old text', target_url: 'https://a.in/x', file_id: fileId });
  await save('ad', 'ad_1', { name: 'Only the name' });
  expect(sent.at(-1)!.body).toEqual({ name: 'Only the name' });
  const before = sent.length;
  for (const bad of [{ title: 'ab' }, { title: 'x'.repeat(51) }, { body: '' }, { link: 'http://a.in' }, {}]) expect((await save('ad', 'ad_1', bad)).status).toBe(400);
  expect(sent.length).toBe(before);
});

test('nothing is saved over someone else’s change, on an archived thing, or on something unknown', async () => {
  const { agent, key, look, things, sent, save } = await live();
  const { rev } = await look('ad', 'ad_1');
  things.ad_1.creative.body = 'Changed at OpenAI';
  expect((await agent.put('/api/ad-control/edit').send({ level: 'ad', key: key('ad_1'), rev, changes: { title: 'Mine' } }).expect(400)).body.error).toMatch(/changed at ChatGPT Ads just now/);
  things.ad_1.status = 'archived';
  expect((await save('ad', 'ad_1', { title: 'Mine' })).body.error).toMatch(/archived/);
  await agent.get('/api/ad-control/edit').query({ level: 'ad', key: key('ad_404') }).expect(400);
  expect((await save('campaign', 'cmpn_1', { places: [] })).body.error).toMatch(/at least one place/);
  expect((await save('campaign', 'cmpn_1', { totalBudget: 5000 })).body.error).toMatch(/no total budget/);
  expect(sent).toEqual([]);
});

test('a higher budget asks again above the monthly ceiling, and never passes the limit for ads made in Puppy', async () => {
  const { save, sent } = await live({}, { performance: { monthlyBudget: 1000 } });
  expect((await save('campaign', 'cmpn_1', { dailyBudget: 1500 })).body.warning).toMatch(/monthly ceiling/);
  expect(sent).toEqual([]);
  expect((await save('campaign', 'cmpn_1', { dailyBudget: 700 })).body.ok).toBe(true);
  expect((await save('campaign', 'cmpn_1', { dailyBudget: 1500 }, { sure: true })).body.ok).toBe(true);
  expect(sent.length).toBe(2);
});

test('an ad made in Puppy can be managed before it has numbers, and its draft follows', async () => {
  const { agent, key } = await workspace({ performance: { dailyBudgetLimit: 1000 } });
  const { sent, things } = fakeOpenai();
  const id = await draft(agent);
  await approve(agent, id).expect(202);
  await run(id);
  const look = async (level: string, x: string) => (await agent.get('/api/ad-control/edit').query({ level, key: key(x) }).expect(200)).body;
  const save = async (level: string, x: string, changes: object) => agent.put('/api/ad-control/edit').send({ level, key: key(x), rev: (await look(level, x)).rev, changes });
  expect((await save('campaign', 'cmpn_9', { dailyBudget: 1200 })).body.error).toMatch(/limit of ₹1,000/);
  expect((await save('campaign', 'cmpn_9', { dailyBudget: 950 })).body.ok).toBe(true);
  expect((await save('ad', 'ad_9', { title: 'Fresh title' })).body.ok).toBe(true);
  expect(await part(id)).toMatchObject({ dailyBudget: 950, title: 'Fresh title', status: 'in_review' });
  for (const [level, x] of [['campaign', 'cmpn_9'], ['adset', 'adgrp_9'], ['ad', 'ad_9']]) {
    expect((await agent.get('/api/ad-control').query({ level, key: key(x!) }).expect(200)).body.state).toBe('paused');
    await agent.post('/api/ad-control').send({ level, key: key(x!), action: 'restart' }).expect(200);
    expect(things[x!].status).toBe('active');
  }
  await agent.post('/api/ad-control').send({ level: 'ad', key: key('ad_9'), action: 'pause' }).expect(200);
  expect(things.ad_9.status).toBe('paused');
  expect(sent.at(-1)!.path).toBe('/ads/ad_9/pause');
});

test('an ad on both platforms needs both, and each problem says which one it is about', async () => {
  const { agent, tenantId } = await workspace();
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: '900', status: 'connected', canPublish: true, connectedAt: new Date(), sealedToken: seal(JSON.stringify({ accessToken: 'T' }), tokenContext({ tenantId, network: 'meta' })) });
  await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '7', name: 'M', currency: 'INR', timezone: TZ });
  jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ currency: 'INR', min_daily_budget: 9322 })));
  const { id, targets } = (await agent.post('/api/drafts').send({}).expect(201)).body;
  expect(targets.map((t: any) => t.network)).toEqual(['meta']);
  await agent.put(`/api/drafts/${id}`).send({ name: 'Java', startDate: today, objective: 'traffic', link: 'https://codebegun.com', targets: { openai: { ...PART, link: '', title: '' }, meta: { dailyBudget: 500, pageId: '5' } } }).expect(200);
  // The shared address is enough for ChatGPT. The Meta text and city are still asked for.
  expect(await problems(agent, id)).toEqual(['Write the main text.', 'Write a headline.', 'Add a picture.', 'ChatGPT Ads: Write a title of at least 3 letters.', 'Choose at least one place.']);
});
