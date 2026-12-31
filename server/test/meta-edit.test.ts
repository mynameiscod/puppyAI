import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queuePublish: jest.fn(async () => undefined), queueMedia: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => false), resetMail: jest.fn() }));
import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, Activity, AdDraft, AdMetric, Connection, Metric, Tenant, User } from '../src/models';
import { seal } from '../src/services/crypto';
import { addDays, dayStart, todayIn } from '../src/services/dates';
import { tokenContext } from '../src/services/sync';

/** Editing what is already at Meta, against a stand-in that refuses every call it was not told about. */
const app = createApp();
const TZ = 'Asia/Kolkata', today = todayIn(TZ);
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

const FORM = { type: 'APPLY_NOW', value: { link: 'http://fb.me/', lead_gen_form_id: '77' } };
const HYD = { key: '1', name: 'Hyderabad', region: 'Telangana', country: 'IN', radius: 25, distance_unit: 'kilometer' }, MILES = { key: '2', name: 'Pune', radius: 10, distance_unit: 'mile' };
const things = (): Record<string, any> => ({
  10: { name: 'Campaign', status: 'ACTIVE' },
  20: { name: 'Set', status: 'ACTIVE', daily_budget: '50000', targeting: { geo_locations: { cities: [HYD, MILES], location_types: ['home', 'recent'] }, age_min: 20, age_max: 30, locales: [46], custom_audiences: [{ id: '9' }], targeting_automation: { advantage_audience: 0 } } },
  30: { name: 'Ad', status: 'ACTIVE', creative: { id: '300', url_tags: 'utm_source=fb', degrees_of_freedom_spec: { creative_features_spec: { standard_enhancements: { enroll_status: 'OPT_OUT' }, image_touchups: { enroll_status: 'OPT_OUT' } } },
    object_story_spec: { page_id: '55', instagram_user_id: '66', link_data: { message: 'Old text', name: 'Old head', description: 'D', link: 'http://fb.me/', image_hash: 'aaa', picture: 'https://x/y.jpg', call_to_action: FORM } } } },
});
function fakeMeta(s: Record<string, any>) {
  const sent: { path: string; fields: Record<string, any> }[] = [], refuse: Record<string, [number, object] | undefined> = {};
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input)), path = url.pathname.replace(/^\/v[\d.]+/, ''), id = path.slice(1);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.host !== 'graph.facebook.com') throw new Error(`Unexpected request: ${url}`);
    if (init?.method !== 'POST') { if (s[id]) return json({ id, account_id: '7', effective_status: s[id].status, ...s[id] }); throw new Error(`Unexpected request: ${url}`); }
    const fields: Record<string, any> = {};
    for (const [k, v] of (init.body as FormData).entries()) if (k !== 'appsecret_proof') { try { fields[k] = JSON.parse(String(v)); } catch { fields[k] = v; } }
    if (path.endsWith('/adimages')) return json({ images: { a: { hash: 'newhash' } } });
    sent.push({ path, fields });
    if (refuse[path]) return json(refuse[path]![1], refuse[path]![0]);
    if (path === '/act_7/adcreatives') return json({ id: '301' });
    if (!s[id]) throw new Error(`Unexpected request: ${url}`);
    return json({ success: true });
  });
  return { sent, refuse };
}
async function setup(over: Record<string, any> = {}, { canPublish = true, performance = null as object | null } = {}) {
  const tenantId = (await Tenant.create({ name: 'CB', performance }))._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: '900', login: 'Asha', status: 'connected', canPublish, connectedAt: new Date(), sealedToken: seal(JSON.stringify({ accessToken: 'T' }), tokenContext({ tenantId, network: 'meta' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '7', name: 'Main', currency: 'INR', timezone: TZ });
  const base = { tenantId, accountId: account._id, campaignId: '10', campaignName: 'Campaign', date: addDays(today, -1), impressions: 1, clicks: 1, results: 1, spendMicros: 1, syncId: 'x' };
  await Metric.create({ ...base, campaignStatus: 'ACTIVE' });
  await AdMetric.create({ ...base, adsetId: '20', adsetName: 'Set', adsetStatus: 'ACTIVE', adId: '30', adName: 'Ad', adStatus: 'ACTIVE' });
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role: 'owner', platformAdmin: true });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  const agent = request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
  const s = things();
  for (const [id, o] of Object.entries(over)) s[id] = { ...s[id], ...o };
  const key = (id: string) => `${account._id}:${id}`;
  const look = async (level: string, id: string) => (await agent.get('/api/ad-control/edit').query({ level, key: key(id) }).expect(200)).body;
  const save = async (level: string, id: string, changes: object, more: object = {}) => agent.put('/api/ad-control/edit').send({ level, key: key(id), rev: (await look(level, id)).rev, changes, ...more });
  return { tenantId, account, agent, key, s, look, save, ...fakeMeta(s) };
}

test('an ad set: budget in paise, last day, and an audience where only the change differs', async () => {
  const { look, save, sent, agent } = await setup();
  expect(await look('adset', '20')).toMatchObject({ network: 'meta', dailyBudget: 500, totalBudget: null, ends: true, endDate: null, note: null, places: null, hints: null,
    audience: { cities: [{ key: '1', name: 'Hyderabad, Telangana', radius: 25, country: 'IN' }, { key: '2', name: 'Pune', radius: 16 }], ages: { min: 20, max: 30 }, genders: 'all' } });
  const end = addDays(today, 9);
  expect((await save('adset', '20', { name: 'Set 2', dailyBudget: 650.5, endDate: end, ages: { min: 21, max: 35 }, genders: 'women', cities: [{ key: '2', name: 'Pune', radius: 16 }, { key: '3', name: 'Warangal', radius: null }] })).body).toEqual({ ok: true, review: false });
  expect(sent).toEqual([{ path: '/20', fields: { name: 'Set 2', daily_budget: 65050, end_time: dayStart(addDays(end, 1), TZ).getTime() / 1000,
    targeting: { geo_locations: { cities: [MILES, { key: '3' }], location_types: ['home', 'recent'] }, age_min: 21, age_max: 35, genders: [2], locales: [46], custom_audiences: [{ id: '9' }], targeting_automation: { advantage_audience: 0 } } } }]);
  expect((await agent.get('/api/ads?days=7')).body.adsets[0]).toMatchObject({ name: 'Set 2', canEdit: true });
  expect((await Activity.find())[0]!.text).toMatch(/^Changed the ad set "Set" on Meta: name to "Set 2"; daily budget from ₹500 to ₹651/);
  await save('adset', '20', { dailyBudget: 400 });
  expect(sent.at(-1)!.fields).toEqual({ daily_budget: 40000 });
});

test('a last day is taken away with a zero, but not from a total budget', async () => {
  const end = addDays(today, 3), end_time = new Date(dayStart(addDays(end, 1), TZ)).toISOString();
  const { look, save, sent, s } = await setup({ 20: { end_time } });
  expect((await look('adset', '20')).endDate).toBe(end);
  await save('adset', '20', { endDate: null });
  expect(sent.at(-1)!.fields).toEqual({ end_time: 0 });
  delete s['20'].daily_budget; s['20'].lifetime_budget = '900000';
  expect((await look('adset', '20')).totalBudget).toBe(9000);
  expect((await save('adset', '20', { endDate: null })).body.error).toMatch(/needs a last day/);
});

test('what Puppy cannot show whole is left alone and explained', async () => {
  const { look, save, sent } = await setup({ 20: { targeting: { geo_locations: { custom_locations: [{ latitude: 1, longitude: 1 }], cities: [HYD] }, age_min: 18, targeting_automation: { advantage_audience: 1 } } } });
  expect(await look('adset', '20')).toMatchObject({ audience: { cities: null, ages: null, genders: null }, note: expect.stringMatching(/does not show.*Advantage\+/) });
  expect((await save('adset', '20', { cities: [{ key: '3', name: 'X', radius: null }], genders: 'men', ages: { min: 18, max: 20 } })).status).toBe(400);
  expect(await look('campaign', '10')).toMatchObject({ dailyBudget: null, ends: false, note: expect.stringMatching(/on its ad sets/) });
  expect((await save('campaign', '10', { dailyBudget: 900 })).body.error).toMatch(/no daily budget here/);
  expect(sent).toEqual([]);
});

test('new words make a new version that keeps everything else, and the ad is pointed at it', async () => {
  const { look, save, sent, agent, account } = await setup();
  expect((await look('ad', '30')).card).toEqual({ title: 'Old head', body: 'Old text', link: null, description: 'D', cta: 'APPLY_NOW', ctas: ['APPLY_NOW', 'LEARN_MORE', 'SIGN_UP'], fileId: 'aaa', canPicture: true, limits: { title: 80, body: 2000 } });
  expect((await save('ad', '30', { body: 'కొత్త text', cta: 'SIGN_UP', description: '' })).body).toEqual({ ok: true, review: true });
  expect(sent).toEqual([
    { path: '/act_7/adcreatives', fields: { name: 'Ad', url_tags: 'utm_source=fb', degrees_of_freedom_spec: { creative_features_spec: { image_touchups: { enroll_status: 'OPT_OUT' } } },
      object_story_spec: { page_id: '55', instagram_user_id: '66', link_data: { message: 'కొత్త text', name: 'Old head', description: '', link: 'http://fb.me/', image_hash: 'aaa', call_to_action: { ...FORM, type: 'SIGN_UP' } } } } },
    { path: '/30', fields: { creative: { creative_id: '301' } } }]);
  const { fileId } = (await agent.post(`/api/drafts/picture?account=${account._id}`).set('Content-Type', 'application/octet-stream').send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40)])).expect(200)).body;
  await save('ad', '30', { fileId });
  expect(sent.at(-2)!.fields.object_story_spec.link_data).toMatchObject({ image_hash: 'newhash', message: 'Old text' });
  await save('ad', '30', { name: 'New name' });
  expect(sent.at(-1)).toEqual({ path: '/30', fields: { name: 'New name' } });
  const count = sent.length;
  for (const bad of [{ body: ' ' }, { title: '' }, { title: 'x'.repeat(81) }, { cta: 'CONTACT_US' }, { link: 'http://a.in' }, {}]) expect((await save('ad', '30', bad)).status).toBe(400);
  expect(sent.length).toBe(count);
});

test('website and video ads change in both places Meta keeps the address, and the video stays', async () => {
  const site = { type: 'LEARN_MORE', value: { link: 'https://a.in/' } };
  const one = await setup({ 30: { creative: { id: '1', object_story_spec: { page_id: '55', link_data: { message: 'T', name: 'H', link: 'https://a.in/', image_hash: 'a', call_to_action: site } } } } });
  await one.save('ad', '30', { link: 'https://b.in/' });
  expect(one.sent[0]!.fields.object_story_spec.link_data).toMatchObject({ link: 'https://b.in/', call_to_action: { value: { link: 'https://b.in/' } } });
  jest.restoreAllMocks(); await clearDb();
  const two = await setup({ 30: { creative: { id: '1', object_story_spec: { page_id: '55', video_data: { video_id: '5', message: 'T', title: 'H', image_url: 'https://x', image_hash: 'cover', call_to_action: site } } } } });
  expect(await two.look('ad', '30')).toMatchObject({ card: { title: 'H', link: 'https://a.in/', canPicture: false }, note: expect.stringMatching(/video/) });
  expect((await two.save('ad', '30', { fileId: 'abc' })).status).toBe(400);
  await two.save('ad', '30', { title: 'H2' });
  expect(two.sent[0]!.fields.object_story_spec.video_data).toEqual({ video_id: '5', message: 'T', title: 'H2', link_description: '', image_hash: 'cover', call_to_action: site });
});

test.each([
  ['a carousel', { object_story_spec: { link_data: { child_attachments: [{}, {}] } } }], ['an existing post', { effective_object_story_id: '1_2' }], ['mixed texts', { asset_feed_spec: { bodies: [{}] }, object_story_spec: { link_data: {} } }],
])('%s can only be renamed', async (_n, creative) => {
  const { look, save, sent } = await setup({ 30: { creative: { id: '1', ...creative } } });
  expect(await look('ad', '30')).toMatchObject({ card: null, note: expect.stringMatching(/Meta Ads Manager/) });
  expect((await save('ad', '30', { title: 'New' })).status).toBe(400);
  expect((await save('ad', '30', { name: 'Renamed' })).status).toBe(200);
  expect(sent).toEqual([{ path: '/30', fields: { name: 'Renamed' } }]);
});

test('when Meta refuses the new version the ad is not touched, and Meta’s reason is shown', async () => {
  const { save, sent, refuse } = await setup();
  refuse['/act_7/adcreatives'] = [400, { error: { code: 100, error_user_msg: 'The text is not allowed.' } }];
  expect((await save('ad', '30', { title: 'New' })).body.error).toMatch(/The text is not allowed/);
  expect(sent.map((x) => x.path)).toEqual(['/act_7/adcreatives']);
  expect(await Activity.countDocuments()).toBe(0);
});

test('it needs ad creation, the right account, a live thing and no change in between', async () => {
  const off = await setup({}, { canPublish: false });
  await off.agent.get('/api/ad-control/edit').query({ level: 'ad', key: off.key('30') }).expect(400);
  jest.restoreAllMocks(); await clearDb();
  const { agent, key, s, look, save, sent } = await setup();
  const { rev } = await look('ad', '30');
  s['30'].creative = { ...s['30'].creative, id: '999' };
  expect((await agent.put('/api/ad-control/edit').send({ level: 'ad', key: key('30'), rev, changes: { title: 'Mine' } }).expect(400)).body.error).toMatch(/changed at Meta just now/);
  s['30'].status = 'ARCHIVED';
  expect((await save('ad', '30', { title: 'Mine' })).body.error).toMatch(/archived/);
  s['30'] = { ...s['30'], account_id: '8' };
  await agent.get('/api/ad-control/edit').query({ level: 'ad', key: key('30') }).expect(400);
  expect(sent).toEqual([]);
});

test('a higher budget on an ad made in Puppy respects the limits, and its draft follows', async () => {
  const { save, account, tenantId, sent } = await setup({}, { performance: { dailyBudgetLimit: 1000, monthlyBudget: 900 } });
  const d = await AdDraft.create({ tenantId, createdBy: 'A', name: 'Ad', creative: { headline: 'Old head' }, targets: { meta: { accountId: account._id, dailyBudget: 500, status: 'active', ids: { campaignId: '10', adsetId: '20', adId: '30' } } } });
  expect((await save('adset', '20', { dailyBudget: 1200 })).body.error).toMatch(/limit of ₹1,000/);
  expect((await save('adset', '20', { dailyBudget: 950 })).body.warning).toMatch(/monthly ceiling/);
  expect(sent).toEqual([]);
  expect((await save('adset', '20', { dailyBudget: 950 }, { sure: true })).body.ok).toBe(true);
  await save('ad', '30', { title: 'New head' });
  expect((await AdDraft.findById(d._id))!.toObject()).toMatchObject({ creative: { headline: 'Old head' }, targets: { meta: { dailyBudget: 950, status: 'in_review' } } });
});

test('states and countries can be added and taken away, and a city inside a chosen state is refused', async () => {
  const AP = { key: '1', name: 'Andhra Pradesh', country: 'IN' }, both = { cities: [{ ...HYD, region_id: '5' }], regions: [AP], location_types: ['home', 'recent'] };
  const { look, save, sent } = await setup({ 20: { targeting: { geo_locations: both, age_min: 18 } } });
  const now = (await look('adset', '20')).audience.cities;
  expect(now).toEqual([{ key: '1', name: 'Hyderabad, Telangana', radius: 25, country: 'IN', region: '5' }, { key: '1', name: 'Andhra Pradesh, India', radius: null, kind: 'region', country: 'IN' }]);
  const US = { key: 'US', name: 'United States', radius: null, kind: 'country', country: 'US' };
  expect((await save('adset', '20', { cities: [now[0], { key: '5', name: 'Telangana, India', radius: null, kind: 'region', country: 'IN' }] })).body.error).toMatch(/Hyderabad.*already inside Telangana/);
  expect((await save('adset', '20', { cities: [now[0], US] })).status).toBe(200);
  expect(sent.at(-1)!.fields.targeting.geo_locations).toEqual({ cities: both.cities, countries: ['US'], location_types: ['home', 'recent'] });
  expect((await save('adset', '20', { cities: [now[1]] })).status).toBe(200);
  expect(sent.at(-1)!.fields.targeting.geo_locations).toEqual({ regions: [{ key: '1' }], location_types: ['home', 'recent'] });
});

test('an ad set with pincodes can be changed', async () => {
  const zip = { key: 'IN:500038', name: '500038', primary_city_id: 4, region_id: 50, country: 'IN' };
  const { look, save, sent } = await setup({ 20: { targeting: { geo_locations: { zips: [zip], location_types: ['home'] }, age_min: 18 } } });
  const now = (await look('adset', '20')).audience.cities;
  expect(now).toEqual([{ key: 'IN:500038', name: '500038', radius: null, kind: 'zip', country: 'IN', region: '50', city: '4' }]);
  expect((await save('adset', '20', { cities: [...now, { key: 'IN:500016', name: '500016', radius: null, kind: 'zip', country: 'IN' }] })).status).toBe(200);
  expect(sent.at(-1)!.fields.targeting.geo_locations).toEqual({ zips: [{ key: 'IN:500038' }, { key: 'IN:500016' }], location_types: ['home'] });
});

test('placements and details of an ad set can be changed, and the rest of the audience is kept', async () => {
  const targeting = { geo_locations: { countries: ['IN'] }, age_min: 18, publisher_platforms: ['facebook'], facebook_positions: ['feed'], locales: [46], flexible_spec: [{ interests: [{ id: '600', name: 'Java' }] }], exclusions: { interests: [{ id: '1', name: 'X' }] } };
  const { look, save, sent } = await setup({ 20: { targeting } });
  const now = await look('adset', '20');
  expect(now.audience).toMatchObject({ where: { placements: ['facebook.feed'], devices: 'all' }, who: { details: [{ id: '600', name: 'Java', kind: 'interests' }], education: [] } });
  expect(now.note).toMatch(/leaves out some people/);
  expect((await save('adset', '20', { where: { placements: ['facebook.marketplace'], devices: 'all' } })).body.error).toMatch(/Facebook Feed/);
  expect((await save('adset', '20', { where: { placements: ['facebook.feed', 'instagram.stream'], devices: 'mobile' }, who: { ...now.audience.who, education: [3] } })).status).toBe(200);
  expect(sent.at(-1)!.fields.targeting).toEqual({ ...targeting, publisher_platforms: ['facebook', 'instagram'], instagram_positions: ['stream'], device_platforms: ['mobile'], flexible_spec: [...targeting.flexible_spec, { education_statuses: [3] }] });
  expect((await Activity.findOne().sort({ createdAt: -1 }))!.text).toMatch(/placements to 2 chosen, mobile only.*detailed audience to Java; 1 education level\b/);
});
