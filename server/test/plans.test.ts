import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined), queueIdeas: jest.fn(async () => undefined), queueCrm: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: jest.fn(() => true), resetMail: jest.fn() }));

import { comparePlan, computePlan, DEFAULT_PLANNING, ESTIMATE_CPL, planAddDays, type PlanContext, type PlanInput } from '@puppy/shared';
import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, Activity, Connection, Crm, CrmLead, Metric, Plan, Product, Tenant, User } from '../src/models';
import { todayIn } from '../src/services/dates';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  currency: 'INR', today: '2026-12-21', planning: { ...DEFAULT_PLANNING, rateSource: 'typed' }, own: null, products: [],
  channels: [
    { network: 'meta', connected: true, spend: 135000, leads: 900, cpl: 150, bestCpl: null, worstCpl: null },
    { network: 'google', connected: false, spend: 0, leads: 0, cpl: null, bestCpl: null, worstCpl: null },
  ],
  crm: { connected: true, matchedShare: 0.8 },
  competitors: { longRunDays: null, activePerAdvertiser: null, sample: 0 },
  monthlyBudget: null, minSpend: 1000, campaigns: [], ...over,
});
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  name: 'Java February', productId: null, product: { name: 'Java', fee: 40000, deliveryCost: 10000, otherCost: 5000, profitWanted: 10000 },
  startDate: '2027-02-01', startTime: '10:00', seats: 30, mode: 'online', city: 'Hyderabad', language: 'en',
  channels: ['meta'], maxBudget: null, rateSource: 'typed', cplOverride: null, ...over,
});

test('a plan works backwards from the seats to leads, days, budget, ads and counselors', () => {
  const r = computePlan(input(), ctx());
  // 30 seats at 25% joining, 60% attending, 50% booking, 40% qualifying, plus the 20% margin.
  expect(r.funnel).toEqual({ seats: 30, attended: 120, booked: 200, qualified: 400, leads: 1000, withMargin: 1200 });
  expect(r.oneIn).toBe(33);
  // Ads stop 3 days before the start and run the 21-day wait.
  expect(r.timeline).toMatchObject({ adsStart: '2027-01-09', adsEnd: '2027-01-29', adsDays: 21, compressed: false, impossible: false, leadsPerDay: 58 });
  expect(r.timeline.weeks.map((w) => w.leads)).toEqual([400, 400, 400]);
  expect(r.timeline.milestones.at(-1)).toEqual({ date: '2027-02-01', label: 'Batch starts at 10:00' });
  // 1,200 leads at the account's own 150 a lead, plus a 10% retargeting reserve.
  expect(r.budget).toMatchObject({ cpl: 150, cplSource: 'own', reserve: 18000, total: 198000, daily: 9429, affordable: 15000, perAdmission: 6600, overAffordable: false });
  expect(r.budget.channels).toEqual([{ network: 'meta', share: 100, leads: 1200, cpl: 150, total: 180000, daily: 8571 }]);
  expect(r.budget.scenarios.map((s) => s.total)).toEqual([158400, 198000, 257400]);
  // 3 ad sets × picture and video × 2 rounds of 14 days.
  expect(r.ads).toMatchObject({ refreshDays: 14, refreshFrom: 'default', rounds: 2, total: 12 });
  // Busy days of 87 leads at 40 a counselor.
  expect(r.counselors).toMatchObject({ busyDay: 87, needed: 3, callsPerDay: 174 });
  expect(r.checklist.find((c) => c.key === 'account:meta')!.status).toBe('ok');
  expect(r.warnings).toEqual([]);
});

test('a plan warns when the date is too close, money runs short, and data is missing', () => {
  const soon = computePlan(input({ startDate: '2027-01-02' }), ctx());
  expect(soon.timeline).toMatchObject({ adsStart: '2026-12-23', adsEnd: '2026-12-30', adsDays: 8, compressed: true, impossible: false });
  expect(soon.warnings.join(' ')).toMatch(/Only 8 days of ads/);
  expect(computePlan(input({ startDate: '2026-12-27' }), ctx()).timeline.impossible).toBe(true);

  // No data on either channel: the playbook example cost and its 2 to 1 split.
  const fresh = computePlan(input({ channels: ['meta', 'google'], maxBudget: 50000, product: { name: 'Java', fee: 20000, deliveryCost: 10000, otherCost: 5000, profitWanted: 4000 } }), ctx({ channels: [], crm: { connected: false, matchedShare: null } }));
  expect(fresh.budget.cplSource).toBe('estimate');
  expect(fresh.budget.channels.map((c) => [c.network, c.share, c.leads, c.cpl])).toEqual([['meta', 67, 800, ESTIMATE_CPL], ['google', 33, 400, ESTIMATE_CPL]]);
  expect(fresh.budget).toMatchObject({ overAffordable: true, overMax: true, affordable: 1000 });
  expect(fresh.warnings.join(' ')).toMatch(/example from the playbook.*above the ₹1,000.*above your limit of ₹50,000/);
  expect(fresh.checklist.filter((c) => c.status === 'missing').map((c) => c.key)).toEqual(['account:meta', 'account:google', 'crm']);

  // A cost per lead the owner types wins over the account's own.
  expect(computePlan(input({ cplOverride: 300 }), ctx()).budget).toMatchObject({ cpl: 300, cplSource: 'typed', total: 396000 });
});

async function owner(tenantId: Types.ObjectId, role: 'owner' | 'viewer' = 'owner') {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}

test('plans are saved with numbers worked out on the server, ticked and removed by the owner', async () => {
  const tenant = await Tenant.create({ name: 'Rival Academy' });
  const tenantId = tenant._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: 'u1', status: 'connected', connectedAt: new Date() });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '111', name: 'Main', currency: 'INR', timezone: 'Asia/Kolkata', health: 'active', syncState: 'ok' });
  const today = todayIn('Asia/Kolkata', new Date());
  await Metric.insertMany(Array.from({ length: 30 }, (_, i) => ({ tenantId, accountId: account._id, campaignId: 'c1', campaignName: 'Java', campaignStatus: 'ACTIVE', date: planAddDays(today, -1 - i), spendMicros: 2000e6, impressions: 1000, clicks: 20, results: 10, syncId: 's' })));
  const product = await Product.create({ tenantId, name: 'Java', fee: 40000, deliveryCost: 10000, otherCost: 5000, profitWanted: 10000 });
  const agent = await owner(tenantId);
  const viewer = await owner(tenantId, 'viewer');

  const list = await agent.get('/api/performance/plans').expect(200);
  expect(list.body.plans).toEqual([]);
  expect(list.body.context.channels.find((c: any) => c.network === 'meta')).toMatchObject({ connected: true, leads: 300, spend: 60000, cpl: 200 });

  const body = { ...input({ productId: String(product._id), startDate: planAddDays(today, 40) }), product: { name: '', fee: 0, deliveryCost: 0, otherCost: 0, profitWanted: 0 } };
  await viewer.post('/api/performance/plans').send(body).expect(403);
  await agent.post('/api/performance/plans').send({ ...body, startDate: today }).expect(400);
  await agent.post('/api/performance/plans').send({ ...body, channels: [] }).expect(400);
  await agent.post('/api/performance/plans').send({ ...body, productId: String(new Types.ObjectId()) }).expect(400);
  // Whatever the browser sends as a result is ignored: the server works it out again.
  const made = await agent.post('/api/performance/plans').send({ ...body, result: { funnel: { leads: 1 } } }).expect(200);
  expect(made.body.result.budget).toMatchObject({ cpl: 200, cplSource: 'own', affordable: 15000 });
  expect(made.body.result.funnel.leads).toBe(1000);
  expect(made.body.createdBy).toBe('owner');

  const changed = await agent.put(`/api/performance/plans/${made.body.id}`).send({ ...body, seats: 60 }).expect(200);
  expect(changed.body.result.funnel.leads).toBe(2000);
  const ticked = await agent.put(`/api/performance/plans/${made.body.id}/ticks`).send({ ticked: ['form', 'form', 'page'] }).expect(200);
  expect(ticked.body.ticked).toEqual(['form', 'page']);
  await viewer.delete(`/api/performance/plans/${made.body.id}`).expect(403);
  await agent.delete(`/api/performance/plans/${made.body.id}`).expect(200);
  expect(await Plan.countDocuments({ tenantId })).toBe(0);
  expect((await Activity.find({ tenantId }).lean()).map((a) => a.text).join(' ')).toMatch(/Removed the plan "Java February"/);

  // Another workspace cannot reach this one's plans.
  const other = await Tenant.create({ name: 'Other' });
  const theirs = await Plan.create({ tenantId: other._id, input: body, result: made.body.result });
  await agent.delete(`/api/performance/plans/${theirs._id}`).expect(404);
});

test('plan vs actual: pace, weeks, steps, projection and advice', () => {
  const inp = input({ campaigns: [{ id: 'c1', name: 'Java' }] });
  const plan = computePlan(inp, ctx());
  // Ads run 9 to 29 Jan: 1,200 leads, 57 a day, at 150 a lead.
  const raw = (asOf: string, perDay: number, cost: number, crm = true) => ({
    asOf,
    days: Array.from({ length: 30 }, (_, i) => planAddDays('2027-01-09', i)).filter((d) => d <= asOf).map((date) => ({ date, spend: perDay * cost, leads: perDay })),
    crm: { connected: crm, days: Array.from({ length: 7 }, (_, i) => ({ date: planAddDays('2027-01-09', i), leads: 40 })), qualified: 120, booked: 50, attended: 30, joined: 3, fees: 120000 },
  });
  const opts = { currency: 'INR', safetyMargin: 20 };

  expect(comparePlan(input(), plan, raw('2027-01-15', 57, 150), opts).pace).toBe('no_campaigns');
  const before = comparePlan(inp, plan, raw('2027-01-05', 57, 150), opts);
  expect(before).toMatchObject({ pace: 'not_started', elapsed: 0, daysLeft: 21 });
  expect(before.advice[0]).toMatch(/start on 9 Jan/);

  // A week in at a third of the planned leads, each lead dearer.
  const slow = comparePlan(inp, plan, raw('2027-01-15', 20, 250), opts);
  expect(slow).toMatchObject({ pace: 'behind', elapsed: 7, daysLeft: 14 });
  expect(slow.toDate).toMatchObject({ planLeads: 400, leads: 140, planSpend: 60000, spend: 35000, crmLeads: 280, cpl: 250, planCpl: 150 });
  expect(slow.weeks.map((w) => [w.leads, w.future])).toEqual([[140, false], [0, true], [0, true]]);
  // Qualified is judged now; attending and joining wait for the ads to end.
  expect(slow.steps.map((s) => [s.id, s.actual, s.used, s.weak])).toEqual([
    ['qualified', 43, 'actual', false], ['demoBooked', 42, 'actual', false], ['demoAttended', 60, 'plan', false], ['joined', 10, 'plan', false],
  ]);
  expect(slow.projected.leads).toBe(420);
  expect(slow.advice.join(' ')).toMatch(/Leads are behind: 140 against 400.*about 76 a day for the 14 days left, about ₹19,000 a day.*Leads cost ₹250 against ₹150/);

  expect(comparePlan(inp, plan, raw('2027-01-15', 70, 150), opts).pace).toBe('ahead');
  expect(comparePlan(inp, plan, raw('2027-01-15', 57, 150), opts).pace).toBe('on_track');
  const done = comparePlan(inp, plan, raw('2027-02-10', 57, 150), opts);
  expect(done).toMatchObject({ pace: 'finished', elapsed: 21, daysLeft: 0, joined: 3 });
  expect(done.steps.find((s) => s.id === 'joined')).toMatchObject({ actual: 10, used: 'actual', weak: true });
  expect(done.advice.join(' ')).toMatch(/Joined: 10% against 25% planned.*Ads ended on 29 Jan: 3 of 30 seats joined so far, ₹1,20,000 in fees/);
  expect(comparePlan(inp, plan, raw('2027-01-15', 57, 150, false), opts).advice.join(' ')).toMatch(/Connect the CRM/);
});

test('saved plans come back with how they are going', async () => {
  const tenant = await Tenant.create({ name: 'Rival Academy' });
  const tenantId = tenant._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: 'u1', status: 'connected', connectedAt: new Date() });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '111', name: 'Main', currency: 'INR', timezone: 'Asia/Kolkata', health: 'active', syncState: 'ok' });
  const today = todayIn('Asia/Kolkata', new Date());
  await Metric.insertMany(Array.from({ length: 10 }, (_, i) => ({ tenantId, accountId: account._id, campaignId: 'c1', campaignName: 'Java Feb', campaignStatus: 'ACTIVE', date: planAddDays(today, -1 - i), spendMicros: 3000e6, impressions: 1000, clicks: 20, results: 20, syncId: 's' })));
  await Crm.create({ tenantId, provider: 'csv', stageMap: [{ name: 'Admitted', step: 'won' }] });
  await CrmLead.insertMany(Array.from({ length: 30 }, (_, i) => ({ tenantId, externalId: `L${i}`, created: planAddDays(today, -1 - (i % 10)), campaign: 'Java Feb', campaignKey: 'java feb', stage: i < 2 ? 'Admitted' : 'New', fee: i < 2 ? 40000 : null, syncedAt: new Date() })));
  const agent = await owner(tenantId);
  const list = await agent.get('/api/performance/plans').expect(200);
  expect(list.body.context.campaigns).toEqual([{ id: 'c1', name: 'Java Feb', network: 'meta' }]);
  // A plan whose ads started 10 days ago (start date 3 + 18 days ahead keeps a 21-day run).
  const body = input({ startDate: planAddDays(today, 14), campaigns: [{ id: 'c1', name: 'Java Feb' }, { id: 'c1', name: 'Java Feb' }] });
  const made = await agent.post('/api/performance/plans').send(body).expect(200);
  expect(made.body.input.campaigns).toEqual([{ id: 'c1', name: 'Java Feb' }]);
  const res = await agent.get('/api/performance/plans').expect(200);
  const actual = res.body.plans[0].actual;
  expect(actual.toDate).toMatchObject({ leads: 0 });
  expect(actual.pace).toBe('not_started');
  // Move the saved plan's ads back so they began 10 days ago.
  const result = { ...made.body.result, timeline: { ...made.body.result.timeline, adsStart: planAddDays(today, -10), adsEnd: planAddDays(today, 10), adsDays: 21 } };
  await Plan.updateOne({ _id: made.body.id }, { result });
  const now = (await agent.get('/api/performance/plans').expect(200)).body.plans[0].actual;
  expect(now.toDate).toMatchObject({ leads: 200, spend: 30000, crmLeads: 30, cpl: 150 });
  expect(now).toMatchObject({ joined: 2, fees: 80000, elapsed: 10 });
});
