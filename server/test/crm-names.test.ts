import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCrm: jest.fn(async () => undefined), queueCalls: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: () => false }));
import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, AdMetric, Connection, Crm, CrmLead, Metric, Tenant, User } from '../src/models';
import { linkAdCampaigns, saveRows } from '../src/services/crm';
import { addDays, todayIn } from '../src/services/dates';

/** Linking a CRM's own short names, like "chatgpt_ads", to the real campaigns. */
const app = createApp();
const DAY = addDays(todayIn('Asia/Kolkata'), -1);
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

async function sessionOf(role: 'owner' | 'viewer', tenantId: Types.ObjectId) {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
const row = (id: string, campaign: string, extra: object = {}) => ({ id, created: DAY, campaign, campaignId: '', adId: '', stage: 'Interested', fee: '', ...extra }) as any;
const ROWS = [row('L1', 'chatgpt_ads'), row('L2', 'ChatGPT_Ads '), row('L3', 'java_conv'), row('L4', 'walkin'), row('L5', 'Lead Generation'), row('L6', '')];
async function workspace() {
  const tenantId = (await Tenant.create({ name: 'CB' }))._id;
  const connection = await Connection.create({ tenantId, network: 'openai', externalUserId: 'a1', status: 'connected', connectedAt: new Date() });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'openai', externalId: 'a1', name: 'CB', currency: 'INR', timezone: 'Asia/Kolkata', syncState: 'ok' });
  for (const [campaignId, campaignName] of [['cmpn_1', 'Lead Generation'], ['cmpn_2', 'Telugu']]) await Metric.create({ tenantId, accountId: account._id, campaignId, campaignName, campaignStatus: 'active', date: DAY, spendMicros: 1000e6, impressions: 100, clicks: 10, results: 1, syncId: 's' });
  await Crm.create({ tenantId, provider: 'custom_api', stageMap: [] });
  await saveRows(tenantId, ROWS);
  return { tenantId, account, owner: await sessionOf('owner', tenantId) };
}
const ids = async (tenantId: Types.ObjectId) => Object.fromEntries((await CrmLead.find({ tenantId }).sort({ externalId: 1 })).map((l) => [l.externalId, l.campaignId]));
const counted = async (owner: any) => (await owner.get('/api/performance').expect(200)).body.brief;

test('only names that are no campaign are offered, once each whatever the capitals', async () => {
  const { owner } = await workspace();
  const crm = (await owner.get('/api/crm').expect(200)).body;
  expect(crm.names.map((n: any) => [n.name.trim().toLowerCase(), n.leads, n.campaignId])).toEqual([['chatgpt_ads', 2, ''], ['java_conv', 1, ''], ['walkin', 1, '']]);
  expect(crm.campaigns).toEqual([{ id: 'cmpn_1', name: 'Lead Generation', network: 'openai' }, { id: 'cmpn_2', name: 'Telugu', network: 'openai' }]);
  expect(crm.matched).toBe(1);
});

test('a linked name counts its old and new leads for that campaign, once each, and can be undone', async () => {
  const { tenantId, owner } = await workspace();
  expect((await counted(owner)).crm).toMatchObject({ leads: 1, unmatched: 5 });
  const saved = (await owner.put('/api/crm/names').send({ names: [{ name: 'chatgpt_ads', campaignId: 'cmpn_2' }, { name: 'java_conv', campaignId: 'cmpn_1' }] }).expect(200)).body;
  expect(saved.matched).toBe(4);
  expect(saved.names.map((n: any) => n.campaignId)).toEqual(['cmpn_2', 'cmpn_1', '']);
  const b = await counted(owner);
  expect(b.crm).toMatchObject({ leads: 4, qualified: 4, unmatched: 2 });
  expect(Object.fromEntries(b.campaigns.map((c: any) => [c.name, c.crm.leads]))).toEqual({ 'Lead Generation': 2, Telugu: 2 });

  // The next CRM read brings the short names back, and a new lead.
  await saveRows(tenantId, [...ROWS, row('L7', 'chatgpt_ads')]);
  expect(await ids(tenantId)).toEqual({ L1: 'cmpn_2', L2: 'cmpn_2', L3: 'cmpn_1', L4: '', L5: '', L6: '', L7: 'cmpn_2' });

  // Changing one name leaves the other alone.
  await owner.put('/api/crm/names').send({ names: [{ name: 'chatgpt_ads', campaignId: 'cmpn_1' }] }).expect(200);
  expect(await ids(tenantId)).toMatchObject({ L1: 'cmpn_1', L3: 'cmpn_1', L7: 'cmpn_1' });
  await owner.put('/api/crm/names').send({ names: [{ name: 'chatgpt_ads', campaignId: '' }, { name: 'java_conv', campaignId: '' }] }).expect(200);
  expect(Object.values(await ids(tenantId))).toEqual(Array(7).fill(''));
});

test('a real campaign ID is kept, an unknown one comes back when undone, and an exact ad ID wins', async () => {
  const { tenantId, account, owner } = await workspace();
  await saveRows(tenantId, [row('K1', 'chatgpt_ads', { campaignId: 'cmpn_1' }), row('K2', 'chatgpt_ads', { campaignId: 'crm-77' }), row('K3', 'chatgpt_ads', { adId: 'ad_9' })]);
  await owner.put('/api/crm/names').send({ names: [{ name: 'chatgpt_ads', campaignId: 'cmpn_2' }] }).expect(200);
  expect(await ids(tenantId)).toMatchObject({ K1: 'cmpn_1', K2: 'cmpn_2', K3: 'cmpn_2' });
  // The ad's own numbers arrive later.
  await AdMetric.create({ tenantId, accountId: account._id, campaignId: 'cmpn_1', campaignName: 'Lead Generation', adsetId: 'g', adId: 'ad_9', date: DAY, spendMicros: 1, impressions: 1, clicks: 1, results: 0, syncId: 's' });
  await linkAdCampaigns(tenantId);
  expect((await ids(tenantId)).K3).toBe('cmpn_1');
  await owner.put('/api/crm/names').send({ names: [{ name: 'chatgpt_ads', campaignId: '' }] }).expect(200);
  expect(await ids(tenantId)).toMatchObject({ K1: 'cmpn_1', K2: 'crm-77', K3: 'cmpn_1', L1: '' });
});

test('owners only, only their own campaigns, and another workspace is not touched', async () => {
  const { tenantId, owner } = await workspace();
  const other = await workspace();
  await Metric.updateMany({ tenantId: other.tenantId, campaignId: 'cmpn_2' }, { campaignId: 'cmpn_other' });
  const send = (agent: any, names: unknown) => agent.put('/api/crm/names').send({ names });
  await send(await sessionOf('viewer', tenantId), [{ name: 'chatgpt_ads', campaignId: 'cmpn_1' }]).expect(403);
  await send(owner, [{ name: 'chatgpt_ads', campaignId: 'cmpn_other' }]).expect(400);
  await send(owner, [{ name: 'chatgpt_ads', campaignId: { $ne: '' } }]).expect(400);
  await send(owner, []).expect(400);
  await send(owner, [{ name: 'chatgpt_ads', campaignId: 'cmpn_1' }]).expect(200);
  expect((await ids(other.tenantId)).L1).toBe('');
  await Crm.deleteMany({ tenantId });
  await send(owner, [{ name: 'chatgpt_ads', campaignId: 'cmpn_1' }]).expect(400);
});
