import { clearDb, startDb, stopDb } from './setup';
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

/** Pausing and restarting ChatGPT ads, against a stand-in for OpenAI that refuses every call it was not told about. */
const app = createApp();
const TZ = 'Asia/Kolkata';
const today = todayIn(TZ);
const KEY = 'sk-ads-manage-0123456789';
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

/** Campaign cmpn_1 holds ad groups adgrp_1 (ads ad_1, ad_2) and adgrp_2 (ad ad_3). */
function fakeOpenai(over: Record<string, object> = {}, answer: { post?: [number, object]; refuseIssues?: boolean } = {}) {
  const s: Record<string, any> = {
    cmpn_1: { status: 'active', budget: { daily_spend_limit_micros: 725_000_000 } }, adgrp_1: { status: 'active' }, adgrp_2: { status: 'active' },
    ad_1: { status: 'active', review_status: 'approved' }, ad_2: { status: 'active', review_status: 'approved' }, ad_3: { status: 'active', review_status: 'approved' },
  };
  for (const [id, o] of Object.entries(over)) Object.assign(s[id], o);
  const sent: string[] = [], keys = new Set<string>();
  const kind: Record<string, string> = { campaigns: 'cmpn', ad_groups: 'adgrp', ads: 'ad' };
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input)), [, , path, id, verb] = url.pathname.split('/');
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    keys.add(String((init?.headers as any)?.Authorization));
    if (url.host !== 'api.ads.openai.com') throw new Error(`Unexpected request: ${url}`);
    if (path === 'ad_groups' && !id && url.searchParams.get('campaign_id') === 'cmpn_1') return json({ data: ['adgrp_1', 'adgrp_2'].map((x) => ({ id: x, ...s[x] })), has_more: false });
    if (!id || !s[id] || !id.startsWith(`${kind[path!]}_`)) throw new Error(`Unexpected request: ${url}`);
    const thing = () => ({ id, name: `Thing ${id}`, ...s[id] });
    if (init?.method === 'POST') {
      if (!['pause', 'activate'].includes(verb!)) throw new Error(`Unexpected request: ${url}`);
      sent.push(`${id} ${verb}`);
      if (answer.post) return json(answer.post[1], answer.post[0]);
      s[id].status = verb === 'pause' ? 'paused' : 'active';
      return json(thing());
    }
    if (answer.refuseIssues && url.searchParams.has('include[]')) return json({ error: { code: 'invalid_include' } }, 400);
    return json(thing());
  });
  return { sent, keys, s };
}

async function sessionOf(role: 'owner' | 'viewer', tenantId: Types.ObjectId, platformAdmin = false) {
  const user = await User.create({ tenantId, name: 'Asha', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role, platformAdmin });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
async function workspace({ canControl = true } = {}) {
  const tenantId = (await Tenant.create({ name: 'CB' }))._id;
  const connection = await Connection.create({ tenantId, network: 'openai', externalUserId: 'adacct_1', login: 'CodeBegun', status: 'connected', canControl, connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: KEY }), tokenContext({ tenantId, network: 'openai' })) });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'openai', externalId: 'adacct_1', name: 'CodeBegun', currency: 'INR', timezone: TZ });
  const base = { tenantId, accountId: account._id, campaignId: 'cmpn_1', campaignName: 'Java', date: addDays(today, -1), impressions: 1, clicks: 1, results: 0, spendMicros: 1, syncId: 'x' };
  await Metric.create({ ...base, campaignStatus: 'active' });
  for (const [adsetId, adId] of [['adgrp_1', 'ad_1'], ['adgrp_1', 'ad_2'], ['adgrp_2', 'ad_3']]) await AdMetric.create({ ...base, adsetId, adsetStatus: 'active', adId, adStatus: 'active' });
  return { tenantId, connection, account, owner: await sessionOf('owner', tenantId, true), key: (id: string) => `${account._id}:${id}` };
}
const look = (agent: any, level: string, key: string) => agent.get('/api/ad-control').query({ level, key });
const change = (agent: any, level: string, key: string, action: string) => agent.post('/api/ad-control').send({ level, key, action });
const adsNow = async (owner: any) => (await owner.get('/api/ads?days=7').expect(200)).body;

test('pausing an ad sends one pause for that ad, is saved, and is written in the activity list', async () => {
  const { owner, key } = await workspace();
  const { sent, keys } = fakeOpenai();
  expect((await change(owner, 'ad', key('ad_1'), 'pause').expect(200)).body).toEqual({ status: 'PAUSED' });
  expect(sent).toEqual(['ad_1 pause']);
  expect([...keys]).toEqual([`Bearer ${KEY}`]);
  expect((await Activity.find()).map((a) => a.text)).toEqual(['Paused the ad "Thing ad_1" on ChatGPT Ads']);
  const { ads } = await adsNow(owner);
  expect(ads.map((a: any) => [a.key, a.status.toUpperCase(), a.running, a.canControl]).sort()).toEqual([
    [key('ad_1'), 'PAUSED', false, true], [key('ad_2'), 'ACTIVE', true, true], [key('ad_3'), 'ACTIVE', true, true]]);
});

test('everything inside a paused campaign or ad group shows as stopped, and comes back when it restarts', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeOpenai();
  await change(owner, 'adset', key('adgrp_1'), 'pause').expect(200);
  let now = await adsNow(owner);
  expect(now.ads.filter((a: any) => a.running).map((a: any) => a.key)).toEqual([key('ad_3')]);
  expect(now.ads.find((a: any) => a.key === key('ad_1')).status).toBe('AD_GROUP_PAUSED');
  await change(owner, 'campaign', key('cmpn_1'), 'pause').expect(200);
  now = await adsNow(owner);
  expect([...now.ads, ...now.adsets].some((x: any) => x.running)).toBe(false);
  expect(now.campaigns).toEqual([{ key: key('cmpn_1'), name: 'Java', status: 'PAUSED', canControl: true, canEdit: false }]);
  // Each thing keeps its own switch, so the restart shows the truth at once.
  await change(owner, 'campaign', key('cmpn_1'), 'restart').expect(200);
  expect((await adsNow(owner)).ads.filter((a: any) => a.running).map((a: any) => a.key)).toEqual([key('ad_3')]);
  expect(sent).toEqual(['adgrp_1 pause', 'cmpn_1 pause', 'cmpn_1 activate']);
});

test('looking changes nothing: it shows the budget in rupees and every reason the ad would not run', async () => {
  const { owner, key } = await workspace();
  const { sent, s } = fakeOpenai({ cmpn_1: { status: 'paused', end_time: 1_577_836_800 }, ad_1: { status: 'paused', serving_issues: [{ code: 'campaign_not_active' }, { code: 'ad_account_payment_method_missing_or_unauthorized' }, { code: 'something_new' }] } });
  const { body } = await look(owner, 'ad', key('ad_1')).expect(200);
  expect(body).toMatchObject({ state: 'paused', dailyBudget: 725, totalBudget: null, budgetOn: 'campaign', blocked: null });
  expect(body.warnings).toEqual([
    'Its campaign "Thing cmpn_1" is also paused. This ad will not run until you restart that too.',
    'Its end date has passed, so it will not run until you change that date in ChatGPT Ads Manager.',
    'The ad account has no working payment method.']);
  s.adgrp_1.status = 'paused'; s.adgrp_2.status = 'paused';
  expect((await look(owner, 'campaign', key('cmpn_1'))).body.warnings[0]).toMatch(/All of its ad groups are paused/);
  expect(sent).toEqual([]);
});

test('a restart says when the ad still will not run, and touches only that ad', async () => {
  const { owner, key } = await workspace();
  const { sent, s } = fakeOpenai({ ad_1: { status: 'paused', review_status: 'in_review' } });
  expect((await change(owner, 'ad', key('ad_1'), 'restart').expect(200)).body.status).toBe('IN_REVIEW');
  Object.assign(s.ad_2, { status: 'paused' }); s.cmpn_1.status = 'paused';
  expect((await change(owner, 'ad', key('ad_2'), 'restart').expect(200)).body.status).toBe('CAMPAIGN_PAUSED');
  expect(sent).toEqual(['ad_1 activate', 'ad_2 activate']);
  expect((await AdMetric.findOne({ adId: 'ad_1' }))!.adStatus).toBe('ACTIVE');
});

test('a campaign OpenAI paused itself is never restarted from Puppy', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeOpenai({ cmpn_1: { status: 'paused', review_resume_confirmation: { system_paused: true, episode_id: 'e1', reason: 'x', required_at: 1 } } });
  expect((await look(owner, 'campaign', key('cmpn_1'))).body.blocked).toMatch(/wants you to confirm/);
  expect((await change(owner, 'campaign', key('cmpn_1'), 'restart').expect(400)).body.error).toMatch(/ChatGPT Ads Manager/);
  expect(sent).toEqual([]);
});

test('already in that state, or archived: nothing is sent', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeOpenai({ ad_1: { status: 'paused' }, ad_2: { status: 'archived' } });
  await change(owner, 'ad', key('ad_1'), 'pause').expect(200);
  expect((await AdMetric.findOne({ adId: 'ad_1' }))!.adStatus).toBe('PAUSED');
  await change(owner, 'ad', key('ad_2'), 'restart').expect(400);
  expect(sent).toEqual([]);
  expect(await Activity.countDocuments()).toBe(0);
});

test('an ad can still be paused when OpenAI will not list its delivery problems', async () => {
  const { owner, key } = await workspace();
  const { sent } = fakeOpenai({}, { refuseIssues: true });
  await change(owner, 'ad', key('ad_1'), 'pause').expect(200);
  expect(sent).toEqual(['ad_1 pause']);
});

test('a read-only key, a refusal or no answer is explained, and nothing is saved', async () => {
  const { owner, key, connection } = await workspace();
  const says = async (post: [number, object]) => { jest.restoreAllMocks(); jest.spyOn(console, 'warn').mockImplementation(() => undefined); fakeOpenai({}, { post }); return (await change(owner, 'ad', key('ad_1'), 'pause').expect(502)).body.error; };
  expect(await says([403, { error: { message: 'no' } }])).toMatch(/may be read-only.*Replace key/);
  expect(await says([400, { error: { message: 'Ad is locked. See https://x.test/?key=1' } }])).toBe('ChatGPT Ads did not accept this. Ad is locked. See.');
  expect(await says([503, {}])).toMatch(/may or may not have happened/);
  expect(await says([200, { id: 'ad_1', status: 'active' }])).toBe('ChatGPT Ads did not make this change.');
  expect((await Connection.findById(connection._id))!.status).toBe('connected');
  await says([401, {}]);
  expect((await Connection.findById(connection._id))!.status).toBe('needs_reconnect');
  expect((await AdMetric.findOne({ adId: 'ad_1' }))!.adStatus).toBe('active');
  expect(await Activity.countDocuments()).toBe(0);
});

test('off until the owner turns it on, and only for people and ads it belongs to', async () => {
  const { tenantId, connection, owner, key } = await workspace({ canControl: false });
  const { sent } = fakeOpenai();
  const other = await workspace();
  const turn = (agent: any, on: unknown, id = String(connection._id)) => agent.post('/api/connections/openai/control').send({ connectionId: id, on });
  expect((await change(owner, 'ad', key('ad_1'), 'pause').expect(400)).body.error).toMatch(/Turn on pause and restart/);
  expect(await adsNow(owner)).toMatchObject({ readOnly: ['openai'], ads: [{ canControl: false }, { canControl: false }, { canControl: false }] });
  const viewer = await sessionOf('viewer', tenantId, true), customer = await sessionOf('owner', tenantId);
  await turn(viewer, true).expect(403);
  await turn(customer, true).expect(403);
  await turn(other.owner, true).expect(404);
  await turn(owner, 'yes').expect(404);
  expect((await Connection.findById(connection._id))!.canControl).toBe(false);

  await turn(owner, true).expect(200);
  expect((await adsNow(owner)).readOnly).toEqual([]);
  await change(viewer, 'ad', key('ad_1'), 'pause').expect(403);
  await change(customer, 'ad', key('ad_1'), 'pause').expect(403);
  await change(other.owner, 'ad', key('ad_1'), 'pause').expect(400);
  await change(owner, 'ad', key('ad_99'), 'pause').expect(400);
  await change(owner, 'ad', `${key('ad_1')}/archive`, 'pause').expect(400);
  // Any owner may take the permission away again.
  await turn(customer, false).expect(200);
  await change(owner, 'ad', key('ad_1'), 'pause').expect(400);
  expect((await Activity.find({ tenantId })).map((a) => a.text)).toEqual(['Turned on pause and restart for ChatGPT Ads (CodeBegun)', 'Turned off pause and restart for ChatGPT Ads (CodeBegun)']);
  expect(sent).toEqual([]);
});

test('replacing the key keeps the owner’s choice, and a Google ad still cannot be changed', async () => {
  const { tenantId, connection, account, owner, key } = await workspace();
  jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: 'adacct_1', name: 'CodeBegun', status: 'active', currency_code: 'INR', timezone: TZ })));
  await owner.post('/api/connections/openai/key').send({ key: 'sk-ads-another-0123456789' }).expect(201);
  expect(await Connection.find({ tenantId })).toMatchObject([{ _id: connection._id, canControl: true }]);
  await Account.updateOne({ _id: account._id }, { network: 'google' });
  expect((await change(owner, 'ad', key('ad_1'), 'pause').expect(400)).body.error).toMatch(/on this network yet/);
});
