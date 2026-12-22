import { clearDb, startDb, stopDb, stubFetch } from './setup';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined) }));
jest.mock('../src/services/mail', () => ({ sendMail: jest.fn(async () => undefined), mailReady: () => true }));
import { createApp } from '../src/app';
import { Account, Connection, User } from '../src/models';
import { signIn } from '../src/middleware/auth';
import { openai } from '../src/providers/openai';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

const KEY = 'sk-ads-test-0123456789abcdef';
async function userOf(role: 'owner' | 'viewer') {
  const user = await User.create({ tenantId: new Types.ObjectId(), name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any;
}
const adAccount = { id: 'acct_1', name: 'CodeBegun ChatGPT', status: 'active', timezone: 'Asia/Kolkata', currency_code: 'INR', review: { status: 'approved' } };

test('a pasted ChatGPT Ads key connects its one ad account, and the key never comes back', async () => {
  const owner = await userOf('owner');
  const calls = stubFetch([['/v1/ad_account', adAccount]]);
  const res = await owner.post('/api/connections/openai/key').send({ key: `  ${KEY}  ` }).expect(201);
  expect(res.body).toEqual({ ok: true, account: 'CodeBegun ChatGPT' });
  expect(JSON.stringify(res.body)).not.toContain(KEY);
  expect(calls.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: `Bearer ${KEY}` } });

  const link = await Connection.findOne({ network: 'openai' }).select('+sealedToken').lean();
  expect(link).toMatchObject({ externalUserId: 'acct_1', login: 'CodeBegun ChatGPT' });
  expect(link!.sealedToken).toBeTruthy();
  expect(JSON.stringify(link)).not.toContain(KEY);
  expect(await Account.findOne({ network: 'openai' }).lean()).toMatchObject({ externalId: 'acct_1', name: 'CodeBegun ChatGPT', currency: 'INR' });

  const list = await owner.get('/api/connections').expect(200);
  expect(JSON.stringify(list.body)).not.toContain(KEY);
  // The same key again updates the one connection instead of adding a second.
  await owner.post('/api/connections/openai/key').send({ key: KEY }).expect(201);
  expect(await Connection.countDocuments({ network: 'openai' })).toBe(1);
});

test('a wrong key, a malformed key, a viewer and a sign-in attempt are all refused', async () => {
  const owner = await userOf('owner');
  stubFetch([['/v1/ad_account', { error: { code: 'invalid_api_key' } }, 401]]);
  const bad = await owner.post('/api/connections/openai/key').send({ key: KEY }).expect(400);
  expect(bad.body.error).toMatch(/did not accept this key/);
  await owner.post('/api/connections/openai/key').send({ key: 'short' }).expect(400);
  await owner.post('/api/connections/openai/key').send({ key: 'has a space in the middle of it' }).expect(400);
  await owner.post('/api/connections/meta/key').send({ key: KEY }).expect(404);
  await owner.post('/api/connections/openai/start').expect(400);
  await (await userOf('viewer')).post('/api/connections/openai/key').send({ key: KEY }).expect(403);
  expect(await Connection.countDocuments()).toBe(0);
});

test('daily numbers read every page, turn spend into millionths, and work without conversion tracking', async () => {
  const urls: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = decodeURIComponent(String(input));
    urls.push(url);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.includes('/campaigns')) return json({ object: 'list', data: [{ id: 'c1', name: 'Courses', status: 'active' }], has_more: false });
    if (url.includes('fields[]=conversions')) return json({ error: { code: 'conversion_tracking_disabled' } }, 400);
    const row = (date: string, spend: number) => ({ campaign_id: 'c1', campaign_name: 'Courses', readable_time: date, spend, impressions: 100, clicks: 4 });
    if (url.includes('after=r1')) return json({ object: 'list', data: [row('2026-12-02', 0.5)], has_more: false, last_id: 'r2' });
    return json({ object: 'list', data: [row('2026-12-01', 12.5)], has_more: true, last_id: 'r1' });
  });
  const rows = await openai.fetchDaily({ accessToken: KEY } as any, {} as any, '2026-12-01', '2026-12-02');
  expect(rows).toEqual([
    expect.objectContaining({ campaignId: 'c1', campaignStatus: 'active', date: '2026-12-01', spendMicros: 12_500_000, clicks: 4, results: 0 }),
    expect.objectContaining({ date: '2026-12-02', spendMicros: 500_000 }),
  ]);
  expect(urls.some((u) => u.includes('"since":"2026-12-01","until":"2026-12-02"'))).toBe(true);
});

test('each ad is placed under its ad group and campaign, read top down, with its own words', async () => {
  const urls: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = decodeURIComponent(String(input));
    urls.push(url);
    const list = (data: unknown[]) => new Response(JSON.stringify({ object: 'list', data, has_more: false }));
    if (url.includes('/insights') && url.includes('fields[]=campaign_id')) return new Response(JSON.stringify({ error: { code: 'invalid_field' } }), { status: 400 });
    if (url.includes('/insights')) return list([{ ad_id: 'ad_1', ad_name: 'Java with AI', readable_time: '2026-12-10', spend: 1000, impressions: 4070, clicks: 38 }]);
    if (url.includes('/campaigns')) return list([{ id: 'cmpn_1', name: 'Java Dec', status: 'active' }, { id: 'cmpn_2', name: 'Empty', status: 'paused' }]);
    if (url.includes('/ad_groups') && url.includes('campaign_id=cmpn_1')) return list([{ id: 'adgrp_1', name: 'Telugu', status: 'active' }]);
    if (url.includes('/ad_groups')) return list([]);
    // The list leaves the picture link empty; the single ad fills it in.
    if (url.includes('/ads?') && url.includes('ad_group_id=adgrp_1')) return list([{ id: 'ad_1', name: 'Java with AI', status: 'active', creative: { title: 'Become a developer', body: 'Learn Java with AI in Telugu', file_id: 'file_9', image_url: null } }]);
    if (url.endsWith('/v1/ads/ad_1')) return new Response(JSON.stringify({ id: 'ad_1', name: 'Java with AI', status: 'active', creative: { title: 'Become a developer', body: 'Learn Java with AI in Telugu', file_id: 'file_9', image_url: 'https://files.openai.com/ad.png' } }));
    throw new Error(`Unexpected request: ${url}`);
  });
  const { rows, creatives } = await openai.fetchAds({ accessToken: KEY } as any, {} as any, '2026-12-10', '2026-12-10');
  expect(rows).toEqual([expect.objectContaining({
    adId: 'ad_1', campaignId: 'cmpn_1', campaignName: 'Java Dec', adsetId: 'adgrp_1', adsetName: 'Telugu', adsetStatus: 'active', spendMicros: 1_000_000_000,
  })]);
  expect(creatives).toEqual([expect.objectContaining({ creativeId: 'ad-ad_1', kind: 'image', imageUrl: 'https://files.openai.com/ad.png', title: 'Become a developer', body: 'Learn Java with AI in Telugu' })]);
});
