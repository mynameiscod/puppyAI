import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined), queueIdeas: jest.fn(async () => undefined), queueCrm: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => true), resetMail: jest.fn() }));

import { createApp } from '../src/app';
import { queueCrm } from '../src/jobs/queue';
import { signIn } from '../src/middleware/auth';
import { AdMetric, Account, Alert, Connection, Crm, CrmLead, Metric, Product, Tenant, User } from '../src/models';
import { guessStep, reached } from '@puppy/shared';
import { ownRates, planningOf } from '../src/services/planning';
import { crmHttp, CrmError, findRecords, flatten, isPrivate, saveRows, syncCrm, toAmount, toCrmDto, toDay, toRows } from '../src/services/crm';
import { open } from '../src/services/crypto';
import { sendMail } from '../src/services/mail';
import { buildBrief, checkAlerts, sendBriefIfDue } from '../src/services/performance';
import { addDays } from '../src/services/dates';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); (sendMail as jest.Mock).mockClear(); (queueCrm as jest.Mock).mockClear(); await clearDb(); });

// 11:30 in India on 21 December: "yesterday" is the 20th.
const NOW = new Date('2026-12-21T06:00:00Z');
const DAY = '2026-12-20';

async function workspace() {
  const tenant = await Tenant.create({ name: 'Rival Academy' });
  const tenantId = tenant._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: 'u1', status: 'connected', connectedAt: NOW });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '111', name: 'Main account', currency: 'INR', timezone: 'Asia/Kolkata', health: 'active', syncState: 'ok' });
  return { tenantId, account, connection };
}
async function userOf(tenantId: Types.ObjectId, role: 'owner' | 'viewer' = 'owner') {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
/** Daily rows for a campaign: spend in rupees and leads per day, for the days given (0 = yesterday). */
async function days(tenantId: Types.ObjectId, accountId: Types.ObjectId, campaignId: string, name: string, list: [number, number, number][]) {
  await Metric.insertMany(list.map(([back, rupees, leads]) => ({
    tenantId, accountId, campaignId, campaignName: name, campaignStatus: 'ACTIVE', date: addDays(DAY, -back),
    spendMicros: rupees * 1e6, impressions: 1000, clicks: 20, results: leads, syncId: 's',
  })));
}
const span = (from: number, to: number, rupees: number, leads: number) => Array.from({ length: to - from + 1 }, (_, i): [number, number, number] => [from + i, rupees, leads]);

test('a CRM address must be public https, and a lead\'s fields are read without personal data', async () => {
  expect(['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '172.20.0.5', '100.64.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1', 'nonsense'].map(isPrivate)).toEqual(Array(10).fill(true));
  expect(['8.8.8.8', '72.62.66.160', '2606:4700::1111'].map(isPrivate)).toEqual([false, false, false]);
  await expect(crmHttp.get('http://crm.example.com/leads', {})).rejects.toThrow(/https/);
  await expect(crmHttp.get('https://169.254.169.254/latest', {})).rejects.toThrow(/private network/);
  await expect(crmHttp.get('https://localhost/leads', {})).rejects.toThrow(/private network/);
  await expect(crmHttp.get('https://user:pw@crm.example.com/', {})).rejects.toThrow(/key box/);

  const body = { ok: true, data: { leads: [{ _id: 'L1', createdAt: '2026-12-01T10:00:00Z', name: 'Ravi', phone: '98480', utm: { campaign: 'DA Ad Campaign', ad: '555' }, stage: 'Demo', paid: 'Rs. 35,000/-' }] } };
  expect(() => findRecords(body, 'data.items')).toThrow(CrmError);
  const records = findRecords(body, 'data.leads');
  expect(flatten(records[0]!)).toMatchObject({ 'utm.campaign': 'DA Ad Campaign', 'utm.ad': '555', stage: 'Demo' });
  const [row] = toRows(records, { id: '_id', created: 'createdAt', campaign: 'utm.campaign', campaignId: '', adId: 'utm.ad', stage: 'stage', fee: 'paid', source: '', counselor: '', firstCall: '', lostReason: '', stageAt: '' });
  expect(row).toEqual({ id: 'L1', created: '2026-12-01T10:00:00Z', campaign: 'DA Ad Campaign', campaignId: '', adId: '555', stage: 'Demo', fee: 'Rs. 35,000/-', source: '', counselor: '', firstCall: '', lostReason: '', stageAt: '' });
  expect(['Rs. 35,000/-', '₹1,200.50', '', 'n/a', '-5'].map(toAmount)).toEqual([35000, 1200.5, null, null, null]);
  expect(JSON.stringify(row)).not.toMatch(/Ravi|98480/);
  expect(findRecords([{ a: 1 }], '')).toHaveLength(1);
  expect(findRecords({ total: 1, rows: [{ a: 1 }] }, '')).toHaveLength(1);
  expect([toDay('2026-12-01T10:00:00Z'), toDay('05/12/2026'), toDay('1765000000'), toDay('soon')]).toEqual(['2026-12-01', '2026-12-05', '2025-12-06', null]);
});

test('the brief: yesterday, weeks, month pace, and cost per qualified and won lead from the CRM', async () => {
  const { tenantId, account } = await workspace();
  await days(tenantId, account._id, 'c1', 'Testing Campaign || Brandstep', span(0, 29, 700, 7));
  await days(tenantId, account._id, 'c2', 'WhatsApp Ads Campaign', span(0, 29, 400, 0.5 as any).map(([d, s], i): [number, number, number] => [d, s, i % 10 === 0 ? 1 : 0]));
  await Crm.create({ tenantId, provider: 'csv', stageMap: [{ name: 'Seat Reserved', step: 'won' }, { name: 'Demo', step: 'qualified' }, { name: 'Lost', step: 'lost' }] });
  const lead = (i: number, campaign: string, stage: string) => ({ tenantId, externalId: `L${i}`, created: addDays(DAY, -(i % 20)), campaign, campaignKey: campaign.toLowerCase().replace(/\s+/g, ' '), stage, syncedAt: NOW });
  await CrmLead.insertMany([
    ...Array.from({ length: 40 }, (_, i) => lead(i, 'testing campaign ||  brandstep', i < 8 ? 'Demo' : i < 10 ? 'Seat Reserved' : 'Lost')),
    ...Array.from({ length: 5 }, (_, i) => lead(100 + i, 'website', 'Demo')),
    lead(200, 'Old campaign', 'Demo'),
  ]);

  const b = (await buildBrief(tenantId, NOW))!;
  expect(b).toMatchObject({ currency: 'INR', day: DAY, yesterday: { spend: 1100, leads: 8 }, last7: { spend: 7700 }, previous7: { spend: 7700 } });
  // 20 finished days in December at 1,100 a day, over a 31-day month.
  expect(b.month).toMatchObject({ label: 'December 2026', spend: 22000, projected: 34100, budget: null, daysLeft: 11 });
  const testing = b.campaigns.find((c) => c.name.startsWith('Testing'))!;
  expect(testing).toMatchObject({ spend: 21000, leads: 210, costPerLead: 100, crm: { leads: 40, qualified: 10, won: 2, lost: 30, costPerQualified: 2100, costPerWon: 10500 } });
  expect(b.crm).toMatchObject({ leads: 40, qualified: 10, won: 2, unmatched: 6 });
  expect(b.notes.join(' ')).toMatch(/Cheapest|WhatsApp Ads Campaign spent/);
});

test('alerts: spend stopped, cost per lead jump, rejected ad, account problem and budget pace; each only once', async () => {
  const { tenantId, account } = await workspace();
  await days(tenantId, account._id, 'c1', 'Leads Campaign', [...span(1, 14, 1000, 10), [0, 0, 0]]);
  const other = await Account.create({ tenantId, connectionId: account.connectionId, network: 'meta', externalId: '222', name: 'Second account', currency: 'INR', timezone: 'Asia/Kolkata', health: 'problem', healthNote: 'Payment is overdue' });
  await days(tenantId, other._id, 'c9', 'DA Ad Campaign', [...span(1, 14, 1000, 10), [0, 3000, 2]]);
  await AdMetric.create({ tenantId, accountId: other._id, campaignId: 'c9', campaignName: 'DA Ad Campaign', adsetId: 's', adId: 'ad1', adName: 'Telugu reel', adStatus: 'DISAPPROVED', date: DAY, spendMicros: 0, impressions: 0, clicks: 0, results: 0, syncId: 's' });
  await Tenant.updateOne({ _id: tenantId }, { performance: { monthlyBudget: 40000 } });

  const fresh = await checkAlerts(tenantId, NOW);
  const byKind = Object.fromEntries(fresh.map((a) => [a.kind, a]));
  expect(Object.keys(byKind).sort()).toEqual(['account_problem', 'ad_rejected', 'budget', 'cpl_spike', 'spend_stopped']);
  expect(byKind.spend_stopped).toMatchObject({ urgent: true, title: 'Main account spent nothing yesterday' });
  expect(byKind.cpl_spike!.title).toBe('DA Ad Campaign: ₹1,500 per lead yesterday');
  expect(byKind.cpl_spike!.detail).toContain('₹100 per lead');
  expect(byKind.ad_rejected!.title).toBe('Ad rejected: Telugu reel');
  expect(byKind.account_problem!.title).toBe('Second account: Payment is overdue');
  expect(byKind.budget!.title).toMatch(/^On pace for/);
  expect(await checkAlerts(tenantId, NOW)).toEqual([]);
  expect(await Alert.countDocuments({ tenantId })).toBe(5);

  // Turned-off kinds and demo accounts stay quiet.
  await Alert.deleteMany({});
  await Tenant.updateOne({ _id: tenantId }, { performance: { alerts: { spend_stopped: false, cpl_spike: false, ad_rejected: false, account_problem: false, budget: false } } });
  expect(await checkAlerts(tenantId, NOW)).toEqual([]);
});

test('the morning brief email goes once a day, after 8 in the workspace\'s time, only when email is on', async () => {
  const { tenantId, account } = await workspace();
  await days(tenantId, account._id, 'c1', 'Leads Campaign', span(0, 10, 1000, 10));
  expect(await sendBriefIfDue(tenantId, NOW)).toBe(false);
  await Tenant.updateOne({ _id: tenantId }, { performance: { channels: { email: true, emails: ['ceo@example.com', 'ops@example.com'] } } });
  expect(await sendBriefIfDue(tenantId, new Date('2026-12-21T02:00:00Z'))).toBe(false);
  expect(await sendBriefIfDue(tenantId, NOW)).toBe(true);
  expect(await sendBriefIfDue(tenantId, NOW)).toBe(false);
  expect(sendMail).toHaveBeenCalledTimes(2);
  const mail = (sendMail as jest.Mock).mock.calls[0][0];
  expect(mail).toMatchObject({ to: 'ceo@example.com', subject: `Puppy brief for ${DAY}` });
  expect(mail.intro).toContain('Yesterday: ₹1,000 spent, 10 leads, ₹100 per lead.');
});

test('settings: owners only, checked, and WhatsApp stays off until it is offered', async () => {
  const { tenantId } = await workspace();
  const owner = await userOf(tenantId);
  const viewer = await userOf(tenantId, 'viewer');
  const good = { monthlyBudget: 150000, alerts: { spend_stopped: true, cpl_spike: false }, spikePercent: 60, minSpend: 300, channels: { email: true, emails: ['CEO@Example.com'], whatsapp: true } };
  await viewer.put('/api/performance/settings').send(good).expect(403);
  await owner.put('/api/performance/settings').send({ ...good, channels: { email: true, emails: ['not-an-email'] } }).expect(400);
  await owner.put('/api/performance/settings').send({ ...good, channels: { email: true, emails: [] } }).expect(400);
  await owner.put('/api/performance/settings').send({ ...good, spikePercent: 5 }).expect(400);
  const saved = (await owner.put('/api/performance/settings').send(good).expect(200)).body;
  expect(saved).toMatchObject({ monthlyBudget: 150000, alerts: { spend_stopped: true, cpl_spike: false, budget: true }, channels: { email: true, emails: ['ceo@example.com'], whatsapp: false } });
  const page = (await viewer.get('/api/performance').expect(200)).body;
  expect(page).toMatchObject({ mode: 'live', settings: { monthlyBudget: 150000 }, emailReady: true, crm: { provider: null } });
  expect(page.brief.currency).toBe('INR');
});

test('CRM by file: only mapped fields arrive, stages are guessed and can be changed, and another workspace sees none', async () => {
  const { tenantId } = await workspace();
  const owner = await userOf(tenantId);
  const mapping = { id: 'Lead ID', created: 'Created', campaign: 'Campaign', campaignId: '', adId: '', stage: 'Stage', fee: 'Fee' };
  await owner.post('/api/crm/import').send({ rows: [{ id: 'a' }] }).expect(409);
  await owner.put('/api/crm').send({ provider: 'hubspot', mapping }).expect(400);
  await owner.put('/api/crm').send({ provider: 'csv', mapping: { ...mapping, stage: '' } }).expect(400);
  await owner.put('/api/crm').send({ provider: 'csv', mapping }).expect(200);
  const rows = [
    { id: 'L1', created: '01/12/2026', campaign: 'DA Ad Campaign', stage: 'Demo', name: 'Ravi', phone: '98480' },
    { id: 'L2', created: '2026-12-02', campaign: 'DA Ad Campaign', stage: 'Seat Reserved', fee: '₹10,000' },
    { id: 'L3', created: '2026-12-03', campaign: 'website', stage: 'Not interested' },
    { id: '', created: '2026-12-03', campaign: 'x', stage: 'Lost' },
  ];
  const res = (await owner.post('/api/crm/import').send({ rows }).expect(200)).body;
  expect([res.saved, res.skipped]).toEqual([3, 1]);
  expect(await CrmLead.findOne({ externalId: 'L1' }).lean()).not.toHaveProperty('name');
  expect((await CrmLead.findOne({ externalId: 'L2' }).lean())!.fee).toBe(10000);
  expect((await CrmLead.findOne({ externalId: 'L1' }).lean())!.fee).toBeNull();
  expect(res.crm.stages.map((s: any) => [s.name, s.step]).sort()).toEqual([['Demo', 'demo_booked'], ['Not interested', 'lost'], ['Seat Reserved', 'reserved']]);
  const changed = (await owner.put('/api/crm/stages').send({ stages: [{ name: 'Demo', step: 'contacted' }, { name: 'Seat Reserved', step: 'won' }, { name: 'X', step: 'bogus' }] }).expect(200)).body;
  expect(changed.stages.find((s: any) => s.name === 'Demo').step).toBe('contacted');

  const stranger = await userOf((await workspace()).tenantId);
  expect((await stranger.get('/api/crm').expect(200)).body).toMatchObject({ provider: null, leads: 0 });
  await owner.delete('/api/crm').expect(200);
  expect(await CrmLead.countDocuments({ tenantId })).toBe(0);
});

test('CRM by web address: tested, saved with the key sealed, read in the background, errors in plain words', async () => {
  const { tenantId } = await workspace();
  const owner = await userOf(tenantId);
  const get = jest.spyOn(crmHttp, 'get').mockResolvedValue({ data: [{ id: 7, created_at: '2026-12-10', campaign: 'DA Ad Campaign', status: 'Admitted', email: 'x@y.z' }] });
  const test = (await owner.post('/api/crm/test').send({ url: 'https://crm.example.com/api/leads?from={from}&to={to}', authHeader: 'Authorization', token: 'secret-token-1', recordsPath: 'data' }).expect(200)).body;
  expect(test.count).toBe(1);
  expect(test.fields.map((f: any) => f.name)).toEqual(['id', 'created_at', 'campaign', 'status', 'email']);
  expect(get.mock.calls[0]![0]).toMatch(/^https:\/\/crm\.example\.com\/api\/leads\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/);
  expect(get.mock.calls[0]![1]).toEqual({ Authorization: 'Bearer secret-token-1' });
  await owner.post('/api/crm/test').send({ url: 'https://crm.example.com', authHeader: 'Bad Header!' }).expect(400);

  const mapping = { id: 'id', created: 'created_at', campaign: 'campaign', campaignId: '', adId: '', stage: 'status' };
  await owner.put('/api/crm').send({ provider: 'custom_api', url: 'http://crm.example.com', mapping }).expect(400);
  const saved = (await owner.put('/api/crm').send({ provider: 'custom_api', url: 'https://crm.example.com/api/leads', authHeader: 'Authorization', token: 'secret-token-1', recordsPath: 'data', mapping }).expect(200)).body;
  expect(saved).toMatchObject({ provider: 'custom_api', tokenSaved: true, url: 'https://crm.example.com/api/leads' });
  expect(JSON.stringify(saved)).not.toContain('secret-token-1');
  expect(queueCrm).toHaveBeenCalledTimes(1);
  const stored = await Crm.findOne({ tenantId }).select('+sealedToken');
  expect(stored!.sealedToken).not.toContain('secret');
  expect(open(stored!.sealedToken!, `${tenantId}:crm`)).toBe('secret-token-1');

  await syncCrm(tenantId, NOW);
  const crm = (await owner.get('/api/crm').expect(200)).body;
  expect(crm).toMatchObject({ leads: 1, lastError: null, syncing: false, stages: [{ name: 'Admitted', leads: 1, step: 'won' }] });
  expect(await CrmLead.findOne({ tenantId }).lean()).toMatchObject({ externalId: '7', created: '2026-12-10', campaignKey: 'da ad campaign', stage: 'Admitted' });

  get.mockRejectedValueOnce(new CrmError('The CRM did not accept the key. Check the key and the header name.'));
  await syncCrm(tenantId, NOW);
  expect((await owner.get('/api/crm').expect(200)).body.lastError).toMatch(/did not accept the key/);
  // A test after saving can use the saved key without retyping it.
  await owner.post('/api/crm/test').send({ url: 'https://crm.example.com/api/leads', authHeader: 'Authorization', recordsPath: 'data' }).expect(200);
  expect(get.mock.calls.at(-1)![1]).toEqual({ Authorization: 'Bearer secret-token-1' });
});

test('funnel steps: stage names are guessed onto the longer funnel, and a lost lead counts only as a lead', () => {
  expect(['New Lead', 'Contacting', 'Connected', 'Interested', 'Demo Scheduled', 'Demo Done', 'Attended', 'Seat Reserved', 'Token paid', 'Admitted', 'Enrolled', 'Not Interested', 'Lost']
    .map(guessStep)).toEqual(['new', 'contacted', 'connected', 'qualified', 'demo_booked', 'demo_attended', 'demo_attended', 'reserved', 'reserved', 'won', 'won', 'lost', 'lost']);
  // Stage names from a real CRM, and common shorthand.
  const real = {
    'Not Eligible Lead': 'lost', 'Non-Eligible': 'lost', 'Ineligible': 'lost', 'Fake Lead': 'lost', 'Lead Lost': 'lost', 'Not Interested': 'lost',
    NRF: 'contacted', RNR: 'contacted', 'DNP': 'contacted', 'Call not answered': 'contacted', 'Call Not Connected': 'contacted', 'No Response': 'contacted', 'Switched Off': 'contacted', 'Not Reachable': 'contacted',
    'Interested - Money Issue': 'qualified', Nurture: 'qualified', Demo: 'demo_booked', 'Seat Reserved': 'reserved', Enrolled: 'won', 'Fee Paid': 'won', 'New Lead': 'new', Eligible: 'new', 'Enquiry': 'new',
  };
  expect(Object.fromEntries(Object.keys(real).map((k) => [k, guessStep(k)]))).toEqual(real);
  expect(['Spoke to student', 'Talked', 'Call picked', 'Not Connected', 'Not picked', 'Unconnected'].map(guessStep)).toEqual(['connected', 'connected', 'connected', 'contacted', 'contacted', 'contacted']);
  expect(reached('qualified', 'connected')).toBe(true);
  expect(reached('contacted', 'connected')).toBe(false);
  expect(reached('demo_attended', 'qualified')).toBe(true);
  expect(reached('reserved', 'won')).toBe(false);
  expect(reached('lost', 'new')).toBe(false);
});

test('planning: own funnel rates from old-enough ad leads, settings checked, products with what an admission may cost', async () => {
  const { tenantId, account } = await workspace();
  await days(tenantId, account._id, 'c1', 'FDE Leads', span(0, 80, 500, 3));
  await Crm.create({ tenantId, provider: 'csv', stageMap: [] });
  const lead = (i: number, back: number, stage: string, campaign = 'FDE Leads') => ({ tenantId, externalId: `L${i}`, created: addDays(DAY, -back), campaign, campaignKey: campaign.toLowerCase(), stage, syncedAt: NOW });
  // 100 leads 30 days old: 40 qualified or further, 20 booked demos, 12 came, 3 joined; 30 lost.
  const stages = [...Array(3).fill('Admitted'), ...Array(9).fill('Demo Done'), ...Array(8).fill('Demo Scheduled'), ...Array(20).fill('Interested'), ...Array(30).fill('Lost'), ...Array(30).fill('New Lead')];
  await CrmLead.insertMany([
    ...stages.map((st, i) => lead(i, 30, st)),
    lead(500, 5, 'Admitted'), // too new to judge with the 21-day wait
    lead(501, 30, 'Admitted', 'walk in'), // not from an ad campaign
  ]);
  const settings = planningOf(null);
  const own = (await ownRates(tenantId, settings, NOW))!;
  expect(own).toMatchObject({ leads: 100, enough: true, counts: { qualified: 40, demoBooked: 20, demoAttended: 12, joined: 3, lost: 30 }, rates: { qualified: 40, demoBooked: 50, demoAttended: 60, joined: 25 } });
  expect((await ownRates(tenantId, { ...settings, lagDays: 60 }, NOW))!.leads).toBe(0);

  const owner = await userOf(tenantId), viewer = await userOf(tenantId, 'viewer');
  const good = { ...settings, rateSource: 'typed', rates: { qualified: 35, demoBooked: 45, demoAttended: 55, joined: 20 }, lagDays: 14 };
  await viewer.put('/api/performance/planning').send(good).expect(403);
  await owner.put('/api/performance/planning').send({ ...good, rates: { ...good.rates, joined: 0 } }).expect(400);
  await owner.put('/api/performance/planning').send({ ...good, counselorMethod: 'crm' }).expect(400);
  await owner.put('/api/performance/planning').send({ ...good, workStart: '19:00', workEnd: '09:00' }).expect(400);
  const saved = (await owner.put('/api/performance/planning').send(good).expect(200)).body;
  expect(saved.settings).toMatchObject({ rateSource: 'typed', lagDays: 14, rates: { joined: 20 } });

  const fde = { name: 'FDE course', fee: 65000, deliveryCost: 20000, otherCost: 5000, profitWanted: 20000, campaigns: [{ id: 'c1', name: 'FDE Leads' }] };
  await viewer.post('/api/performance/products').send(fde).expect(403);
  await owner.post('/api/performance/products').send({ ...fde, fee: 0 }).expect(400);
  const made = (await owner.post('/api/performance/products').send(fde).expect(200)).body;
  expect(made).toMatchObject({ name: 'FDE course', affordable: 20000, campaigns: [{ id: 'c1' }] });
  await owner.put(`/api/performance/products/${made.id}`).send({ ...fde, profitWanted: 10000 }).expect(200);
  const planning = (await viewer.get('/api/performance/planning').expect(200)).body;
  expect(planning.products[0].affordable).toBe(30000);
  expect(planning.campaigns).toEqual([{ id: 'c1', name: 'FDE Leads', network: 'meta' }]);
  expect(planning.own.leads).toBe(100); // the 5-day-old lead is still too new with a 14-day wait

  const stranger = await userOf((await workspace()).tenantId);
  await stranger.delete(`/api/performance/products/${made.id}`).expect(404);
  await owner.delete(`/api/performance/products/${made.id}`).expect(200);
  expect(await Product.countDocuments({ tenantId })).toBe(0);
});

test('report: verdicts from old-enough leads against a product or the average, the weakest step, issues with owners', async () => {
  // The report works back from today; pin only the date so the window is fixed.
  jest.useFakeTimers({ now: NOW, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  try {
  const { tenantId, account } = await workspace();
  const owner = await userOf(tenantId), viewer = await userOf(tenantId, 'viewer');
  // Judged window ends 21 days before yesterday (29 Nov); the last 7 days give the daily budget.
  await days(tenantId, account._id, 'c1', 'Alpha', [...span(22, 61, 1000, 10), ...span(0, 6, 1000, 10)]);
  await days(tenantId, account._id, 'c2', 'Beta', [...span(22, 61, 2000, 5), ...span(0, 6, 2000, 5)]);
  await days(tenantId, account._id, 'c3', 'Gamma', span(22, 61, 500, 3));
  await days(tenantId, account._id, 'c4', 'Delta', span(22, 26, 100, 1));

  const noCrm = (await viewer.get('/api/performance/report').expect(200)).body.report;
  expect(noCrm.crmConnected).toBe(false);
  expect(noCrm.campaigns.every((c: any) => c.verdict === 'wait')).toBe(true);
  expect(noCrm.issues[0].key).toBe('no-crm');

  await Crm.create({ tenantId, provider: 'csv', stageMap: [] });
  let n = 0;
  const leads = (campaign: string, stages: [string, number][], back = 30) => stages.flatMap(([stage, k]) => Array.from({ length: k }, () => ({ tenantId, externalId: `L${n++}`, created: addDays(DAY, -back), campaign, campaignKey: campaign.toLowerCase(), stage, fee: stage === 'Admitted' ? 65000 : null, syncedAt: NOW })));
  await CrmLead.insertMany([
    ...leads('Alpha', [['Admitted', 5], ['Demo Done', 10], ['Interested', 25]]),
    ...leads('Beta', [['Admitted', 3], ['Interested', 27]]),
    ...leads('Gamma', [['Interested', 5]]),
    ...leads('Delta', [['Interested', 2]]),
    ...leads('Alpha', [['Admitted', 4]], 5), // too new to judge
  ]);
  await Product.create({ tenantId, name: 'FDE course', fee: 65000, deliveryCost: 20000, otherCost: 5000, profitWanted: 20000, campaigns: [{ id: 'c1', name: 'Alpha' }] });

  const r = (await viewer.get('/api/performance/report').expect(200)).body.report;
  // The 90-day window would start on 1 Sep, but spend starts on 20 Oct: leads count from then.
  expect(r).toMatchObject({ from: '2026-10-20', to: '2026-11-29', lagDays: 21, crmConnected: true });
  const by = Object.fromEntries(r.campaigns.map((c: any) => [c.name, c]));
  expect(by.Alpha).toMatchObject({ verdict: 'increase', spend: 40000, costPerAdmission: 8000, dailySpend: 1000, newDaily: 1200, product: 'FDE course', target: { value: 20000, basis: 'admission', from: 'product' }, crm: { leads: 40, joined: 5, fees: 325000 } });
  // Beta has no product: 26,667 per admission against the average of 15,000.
  expect(by.Beta).toMatchObject({ verdict: 'cut', newDaily: 1000, target: { value: 15000, from: 'average' } });
  expect(by.Gamma).toMatchObject({ verdict: 'fix' });
  expect(by.Gamma.reason).toMatch(/120 leads in the ad network but only 5 in the CRM/);
  expect(by.Delta.verdict).toBe('wait');
  expect(r.funnel.steps.find((s: any) => s.weakest).id).toBe('intake');
  expect(r.accounts).toEqual([expect.objectContaining({ name: 'Main account', spend: 140500, joined: 8 })]);
  expect(r.issues.map((i: any) => i.key)).toEqual(['step:intake', 'cut']);

  await viewer.put('/api/performance/report/issues/cut').send({ owner: 'Ravi', due: '2026-12-24', done: false }).expect(403);
  await owner.put('/api/performance/report/issues/cut').send({ owner: 'Ravi', due: 'soon', done: false }).expect(400);
  await owner.put('/api/performance/report/issues/cut').send({ owner: 'Ravi', due: '2026-12-24', done: true }).expect(200);
  const again = (await viewer.get('/api/performance/report').expect(200)).body.report;
  expect(again.issues.find((i: any) => i.key === 'cut')).toMatchObject({ owner: 'Ravi', due: '2026-12-24', done: true, role: 'Performance marketer' });
  const stranger = await userOf((await workspace()).tenantId);
  expect((await stranger.get('/api/performance/report').expect(200)).body.report.campaigns).toEqual([]);
  } finally { jest.useRealTimers(); }
});

test('report: each ad is judged on leads spoken to against the average of all ads', async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  try {
  const { tenantId, account } = await workspace();
  const viewer = await userOf(tenantId, 'viewer');
  const when = addDays(DAY, -40);
  const ad = (adId: string, adName: string, spend: number, results: number, date = when, adStatus = 'PAUSED') =>
    ({ tenantId, accountId: account._id, campaignId: 'c1', campaignName: 'Leads', adsetId: 's1', adId, adName, adStatus, date, spendMicros: spend * 1e6, impressions: 1, clicks: 1, results, syncId: 's' });
  await AdMetric.insertMany([
    ad('a1', 'Brand video', 10000, 50), ad('a1', 'Brand video', 700, 3, addDays(DAY, -2), 'ACTIVE'), // last week's spend is outside the window
    ad('a2', 'Founder talk', 20000, 40), ad('a3', 'Static poster', 9000, 30), ad('a4', 'Testimonial', 3000, 20), ad('a5', 'Tiny test', 500, 2),
  ]);
  await Crm.create({ tenantId, provider: 'custom_api', mapping: {}, stageMap: [] });
  let n = 0;
  const leads = (adId: string, stages: [string, number][]) => stages.flatMap(([stage, k]) => Array.from({ length: k }, () => ({ tenantId, externalId: `A${n++}`, created: when, campaign: '', campaignKey: '', adId, stage, syncedAt: NOW })));
  await CrmLead.insertMany([
    ...leads('a1', [['Connected', 6], ['Interested', 3], ['Demo', 1], ['New Lead', 10]]),
    ...leads('a2', [['Connected', 5], ['New Lead', 15]]),
    ...leads('a3', [['New Lead', 10]]),
    ...leads('a4', [['New Lead', 2]]),
    ...leads('zz', [['New Lead', 1]]), ...leads('', [['Enrolled', 1]]),
  ]);
  // A lead from before Puppy has any spend for the account would be credited without its cost.
  await CrmLead.create({ tenantId, externalId: 'early', created: addDays(when, -10), campaign: '', campaignKey: '', adId: 'a1', stage: 'Connected', syncedAt: NOW });
  const r = (await viewer.get('/api/performance/report').expect(200)).body.report;
  expect(r.ads).toMatchObject({ basis: 'connected', average: 2000, withoutAd: 2, leads: 54, from: when });
  const by = Object.fromEntries(r.ads.rows.map((a: any) => [a.name, a]));
  expect(r.ads.rows.map((a: any) => a.name)).toEqual(['Founder talk', 'Brand video', 'Static poster', 'Testimonial', 'Tiny test']);
  expect(by['Brand video']).toMatchObject({ verdict: 'increase', spend: 10000, platformLeads: 50, crm: { leads: 20, connected: 10, demo: 1, joined: 0 }, costPerConnected: 1000, running: true });
  expect(by['Founder talk']).toMatchObject({ verdict: 'cut', costPerConnected: 4000, running: false });
  expect(by['Static poster'].verdict).toBe('cut');
  expect(by['Static poster'].reason).toMatch(/no leads spoken to/);
  expect(by.Testimonial.verdict).toBe('fix');
  expect(by.Testimonial.reason).toMatch(/20 leads in the ad network but only 2/);
  expect(by['Tiny test'].verdict).toBe('wait');
  } finally { jest.useRealTimers(); }
});

test('a CRM lead with only an ad ID is linked to that ad\'s campaign', async () => {
  const { tenantId, account } = await workspace();
  await Crm.create({ tenantId, provider: 'custom_api', mapping: {}, stageMap: [] });
  await days(tenantId, account._id, 'c9', 'Java Leads', span(0, 5, 500, 5));
  const ad = { tenantId, accountId: account._id, campaignId: 'c9', campaignName: 'Java Leads', adsetId: 's1', date: DAY, spendMicros: 1e6, impressions: 1, clicks: 1, results: 1, syncId: 's' };
  await AdMetric.insertMany([{ ...ad, adId: '555' }, { ...ad, adId: '556', date: addDays(DAY, -1) }]);
  const row = (id: string, adId: string) => ({ id, created: DAY, campaign: 'meta_form', campaignId: '', adId, stage: 'New', fee: '' });
  await saveRows(tenantId, [row('L1', '555'), row('L2', '556'), row('L3', '999'), row('L4', '')], NOW);
  const leads = await CrmLead.find({ tenantId }).sort({ externalId: 1 }).lean();
  expect(leads.map((l) => l.campaignId)).toEqual(['c9', 'c9', '', '']);
  expect((await toCrmDto(tenantId)).matched).toBe(2);
  // Read again: the campaign comes back even though the CRM row has none.
  await saveRows(tenantId, [row('L1', '555')], NOW);
  expect((await CrmLead.findOne({ tenantId, externalId: 'L1' }).lean())!.campaignId).toBe('c9');
});
