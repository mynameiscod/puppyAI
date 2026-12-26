import { clearDb, startDb, stopDb } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined), queueIdeas: jest.fn(async () => undefined), queueCrm: jest.fn(async () => undefined) }));

import { createApp } from '../src/app';
import { signIn } from '../src/middleware/auth';
import { Account, Connection, Crm, CrmLead, Metric, Tenant, User } from '../src/models';
import { saveRows, toCrmDto, toTime } from '../src/services/crm';
import { addDays } from '../src/services/dates';
import { buildLeaks } from '../src/services/leaks';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(clearDb);

const NOW = new Date('2026-12-21T06:00:00Z');
const DAY = '2026-12-20';

async function workspace() {
  const tenant = await Tenant.create({ name: 'Rival Academy' });
  const tenantId = tenant._id;
  const connection = await Connection.create({ tenantId, network: 'meta', externalUserId: 'u1', status: 'connected', connectedAt: NOW });
  const account = await Account.create({ tenantId, connectionId: connection._id, network: 'meta', externalId: '111', name: 'Main', currency: 'INR', timezone: 'Asia/Kolkata', health: 'active', syncState: 'ok' });
  return { tenantId, account };
}

test('times as CRMs write them', () => {
  expect(toTime('2026-12-23 08:13:38')!.toISOString()).toBe('2026-12-23T08:13:38.000Z');
  expect(toTime('2026-12-23 08:15:48.122000')!.toISOString()).toBe('2026-12-23T08:15:48.122Z');
  expect(toTime('2026-12-23T14:05:00+05:30')!.toISOString()).toBe('2026-12-23T08:35:00.000Z');
  expect(toTime('23/12/2026 8:13 pm')!.toISOString()).toBe('2026-12-23T20:13:00.000Z');
  expect([toTime('2026-12-23'), toTime(''), toTime('soon')]).toEqual([null, null, null]);
});

test('the leak report follows every lead, shares out the ad money and shows speed, counsellors and lost reasons', async () => {
  const { tenantId, account } = await workspace();
  await Crm.create({ tenantId, provider: 'custom_api', mapping: {}, stageMap: [] });
  // ₹1,000 a day for 11 days, all inside the judged window (which ends 21 days before yesterday).
  await Metric.insertMany(Array.from({ length: 11 }, (_, i) => ({
    tenantId, accountId: account._id, campaignId: 'c1', campaignName: 'Java Leads', campaignStatus: 'ACTIVE', date: addDays(DAY, -25 - i),
    spendMicros: 1000e6, impressions: 1000, clicks: 20, results: 3, syncId: 's',
  })));
  const created = addDays(DAY, -30);
  const rows = [];
  for (let k = 0; k < 3; k++) {
    // Ad leads: 3 never reached, 2 lost over the fee, 2 spoke, 2 demo, 1 enrolled.
    const paid = ['New', 'New', 'New', 'Lost', 'Lost', 'Connected', 'Connected', 'Demo', 'Demo', 'Enrolled'];
    paid.forEach((stage, i) => rows.push({
      id: `P${k}-${i}`, created: `${created} 10:00:00`, campaign: 'Java Leads', campaignId: 'c1', adId: '', stage, fee: '',
      counselor: 'Asha', firstCall: stage === 'New' ? '' : `${created} ${stage === 'Demo' || stage === 'Enrolled' ? '10:03' : '15:00'}:00`, lostReason: stage === 'Lost' ? 'Fee too high' : '',
    }));
    // Walk-ins: no ad money behind them.
    ['Connected', 'Connected', 'Seat Reserved', 'Lost', 'Lost'].forEach((stage, i) => rows.push({
      id: `W${k}-${i}`, created: `${created} 11:00:00`, campaign: 'walkin', campaignId: '', adId: '', stage, fee: '', counselor: 'Ravi', firstCall: `${created} 11:30:00`, lostReason: '',
    }));
  }
  // Two recent leads, too new to judge but counted for speed: called after 2 and 10 minutes.
  rows.push({ id: 'R1', created: `${addDays(DAY, -2)} 09:00:00`, campaign: 'website', campaignId: '', adId: '', stage: 'New', fee: '', firstCall: `${addDays(DAY, -2)} 09:02:00` });
  rows.push({ id: 'R2', created: `${addDays(DAY, -2)} 09:00:00`, campaign: 'website', campaignId: '', adId: '', stage: 'New', fee: '', firstCall: `${addDays(DAY, -2)} 09:10:00` });
  await saveRows(tenantId, rows, NOW);

  const r = (await buildLeaks(tenantId, NOW))!;
  expect(r.journey).toEqual({ leads: 45, notReached: 9, lost: 12, spoke: 24, demo: 12, joined: 6 });
  expect(r.money).toMatchObject({ spend: 11000, paidLeads: 30, joinedPaid: 3 });
  expect(r.steps.map((s) => [s.id, s.from, s.to, s.rate, s.money, s.weakest])).toEqual([
    ['spoke', 45, 24, 53.3, 5500, false], ['demo', 24, 12, 50, 2200, true], ['joined', 12, 6, 50, 2200, false],
  ]);
  expect(r.sources.map((s) => [s.name, s.leads, s.joined, s.paid])).toEqual([['Java Leads', 30, 3, true], ['walkin', 15, 3, false]]);
  expect(r.speed!.median).toBe(6);
  expect(r.speed!.under5).toBe(50);
  const b = Object.fromEntries(r.speed!.buckets.map((x) => [x.id, [x.leads, x.joined]]));
  expect(b).toEqual({ under5: [9, 3], under60: [15, 3], sameDay: [12, 0], later: [0, 0], never: [9, 0] });
  expect(r.counselors!.map((c) => [c.name, c.leads, c.joined, c.median])).toEqual([['Asha', 30, 3, 300], ['Ravi', 15, 3, 30]]);
  expect(r.lostReasons).toEqual({
    reasons: [{ name: 'Fee too high', leads: 6, group: 'saidNo' }],
    groups: [{ id: 'wrongPeople', leads: 0 }, { id: 'noReach', leads: 0 }, { id: 'saidNo', leads: 6 }, { id: 'other', leads: 0 }],
    without: 6, stoppedAt: { notSpoke: 0, spoke: 0, demo: 0, unknown: 12 },
    // Six lost leads each are too few to show a campaign's reasons.
    campaigns: [],
    counselors: [{ name: 'Asha', lost: 6, without: 0 }, { name: 'Ravi', lost: 6, without: 6 }],
  });
  expect(r.campaigns).toBeNull();
  // Twelve more lost walk-ins, so walkin has enough lost leads to show why.
  await saveRows(tenantId, Array.from({ length: 12 }, (_, i) => ({ id: `X${i}`, created: `${created} 11:00:00`, campaign: 'walkin', campaignId: '', adId: '', stage: 'Lost', fee: '', lostReason: i < 8 ? 'Not eligible' : 'No response' })), NOW);
  expect((await buildLeaks(tenantId, NOW))!.lostReasons!.campaigns).toEqual([{ name: 'walkin', lost: 18, without: 6, wrongPeople: 8, noReach: 4, saidNo: 0, other: 0 }]);
  await CrmLead.deleteMany({ tenantId, externalId: /^X/ });

  // With a source field, ad leads group as meta_form and their campaign is listed apart.
  await saveRows(tenantId, rows.map((x) => ({ ...x, source: x.campaign === 'Java Leads' ? 'meta_form' : x.campaign, campaign: x.campaign === 'Java Leads' ? 'Java Leads' : '' })), NOW);
  const s = (await buildLeaks(tenantId, NOW))!;
  expect(s.sources.map((x) => [x.name, x.leads, x.paid])).toEqual([['meta_form', 30, true], ['walkin', 15, false]]);
  expect(s.campaigns!.map((x) => [x.name, x.leads, x.joined, x.paid])).toEqual([['Java Leads', 30, 3, true]]);
});

test('Puppy notes stage changes, finds stuck leads and reads a specific lost stage as the reason', async () => {
  const { tenantId } = await workspace();
  await Crm.create({ tenantId, provider: 'custom_api', mapping: {}, stageMap: [], lastSyncAt: NOW });
  const created = `${addDays(DAY, -30)} 10:00:00`;
  const lead = (id: string, stage: string, more = {}) => ({ id, created, campaign: 'Java Leads', campaignId: '', adId: '', stage, fee: '', counselor: 'Asha', ...more });
  const first = new Date(NOW.getTime() - 10 * 86_400_000);
  await saveRows(tenantId, [lead('A', 'Connected'), lead('B', 'Demo'), lead('C', 'New'), lead('D', 'Connected'), lead('E', '$stage')], first);
  await saveRows(tenantId, [
    lead('A', 'Connected'), lead('B', 'Seat Reserved'), lead('C', 'New'), lead('D', 'Not Eligible Lead'), lead('E', '$stage'),
    lead('F', 'Demo', { stageAt: `${addDays(DAY, -2)} 09:00:00` }), lead('G', 'Lost'),
  ], NOW);

  const e = await CrmLead.findOne({ tenantId, externalId: 'E' }).lean();
  expect(e!.stage).toBe('$stage');
  const b = await CrmLead.findOne({ tenantId, externalId: 'B' }).lean();
  expect([b!.stageAt!.toISOString(), [...b!.stagesSeen].sort()]).toEqual([NOW.toISOString(), ['Demo', 'Seat Reserved']]);
  expect((await CrmLead.findOne({ tenantId, externalId: 'F' }).lean())!.stageAt!.toISOString()).toBe(`${addDays(DAY, -2)}T09:00:00.000Z`);

  const r = (await buildLeaks(tenantId, NOW))!;
  // A and C have not moved for 10 days; E is new and unmoved too. B moved today and F's CRM time is 2 days old.
  expect(r.stuck).toEqual({
    since: first.toISOString(), fromCrm: false, days: 7, total: 3,
    steps: [{ id: 'spoke', leads: 1 }, { id: 'demo', leads: 0 }, { id: 'notReached', leads: 2 }],
    counselors: [{ name: 'Asha', notReached: 2, spoke: 1, demo: 0 }],
  });
  expect(r.lostReasons).toMatchObject({
    reasons: [{ name: 'Not Eligible Lead', leads: 1, group: 'wrongPeople' }], without: 1, stoppedAt: { notSpoke: 0, spoke: 1, demo: 0, unknown: 1 },
  });

  // The owner's choice wins over the guess.
  await Crm.updateOne({ tenantId }, { reasonMap: [{ name: 'Not Eligible Lead', group: 'other' }] });
  expect((await buildLeaks(tenantId, NOW))!.lostReasons!.groups.find((g) => g.id === 'other')!.leads).toBe(1);
  expect((await toCrmDto(tenantId)).reasons).toEqual([{ name: 'Not Eligible Lead', leads: 1, group: 'other' }]);
});

test('without a CRM there is no leak report, and the page asks for it', async () => {
  const { tenantId } = await workspace();
  expect(await buildLeaks(tenantId, NOW)).toBeNull();
  const user = await User.create({ tenantId, name: 'o', email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role: 'viewer' });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  const res = await request(app).get('/api/performance/leaks').set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ leaks: null });
});
