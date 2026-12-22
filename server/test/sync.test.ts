import { clearDb, startDb, stopDb, stubFetch } from './setup';
import { Types } from 'mongoose';
import { Account, AdMetric, Connection, Creative, Metric } from '../src/models';
import { google } from '../src/providers/google';
import { open, seal } from '../src/services/crypto';
import { buildDashboard } from '../src/services/dashboard';
import { addDays, todayIn } from '../src/services/dates';
import { buildAds } from '../src/services/ads';
import { downloadPicture, syncAccount, tokenContext } from '../src/services/sync';

beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

const tenantId = new Types.ObjectId();
const today = todayIn('Asia/Kolkata');
const day = (n: number) => addDays(today, -n);

async function account(over: Record<string, unknown> = {}) {
  const network = (over.network as 'meta' | 'google') ?? 'meta';
  const connection = await Connection.create({
    tenantId, network, externalUserId: String(new Types.ObjectId()), status: 'connected', login: 'L', connectedAt: new Date(),
    sealedToken: seal(JSON.stringify({ accessToken: 't', refreshToken: 'r' }), tokenContext({ tenantId, network })),
  });
  return Account.create({ tenantId, connectionId: connection._id, network, externalId: String(new Types.ObjectId()), name: 'Main', currency: 'INR', timezone: 'Asia/Kolkata', health: 'active', healthNote: 'Active', ...over });
}
const metric = (a: { _id: Types.ObjectId }, date: string, over: Record<string, unknown> = {}) => Metric.create({
  tenantId, accountId: a._id, campaignId: 'c1', campaignName: 'C', date, spendMicros: 100e6, impressions: 1000, clicks: 20, results: 2, syncId: 'old', ...over });
const insight = (date: string, spend: string) => ({ campaign_id: 'c1', campaign_name: 'C', date_start: date, spend, impressions: '1000', clicks: '20',
  actions: [{ action_type: 'lead', value: '3' }, { action_type: 'onsite_conversion.lead_grouped', value: '3' }] });

test('a sealed token opens only in its own context', () => {
  const sealed = seal('secret', 'a:meta');
  expect(open(sealed, 'a:meta')).toBe('secret');
  expect(() => open(sealed, 'b:meta')).toThrow();
});

test('syncing twice does not double spend, and a withdrawn day disappears', async () => {
  const a = await account();
  const routes = (rows: unknown[]): [string, unknown][] => [['/campaigns', { data: [] }], [`"until":"${today}"`, { data: rows }], ['/insights', { data: [] }]];
  stubFetch(routes([insight(day(1), '100.10'), insight(day(2), '50')]));
  await syncAccount(String(a._id));
  await syncAccount(String(a._id));
  expect(await Metric.countDocuments()).toBe(2);
  expect((await Metric.findOne({ date: day(1) }))!.toObject()).toMatchObject({ spendMicros: 100_100_000, results: 3 });
  jest.restoreAllMocks();
  stubFetch(routes([insight(day(1), '90')]));
  await syncAccount(String(a._id));
  expect((await Metric.find()).map((m) => [m.date, m.spendMicros])).toEqual([[day(1), 90_000_000]]);
});

test('an expired login keeps old numbers and asks to reconnect', async () => {
  const a = await account();
  await metric(a, day(1));
  stubFetch([['graph.facebook.com', { error: { code: 190, message: 'token SECRET expired' } }, 400]]);
  await expect(syncAccount(String(a._id))).rejects.toMatchObject({ kind: 'reconnect' });
  expect(await Metric.countDocuments()).toBe(1);
  expect((await Connection.findOne())!.status).toBe('needs_reconnect');
  expect((await Account.findOne())!.syncError).not.toContain('SECRET');
});

test('Google lists clients under a manager and reports accounts it could not open', async () => {
  stubFetch([
    ['oauth2.googleapis.com', { access_token: 'x' }],
    ['listAccessibleCustomers', { resourceNames: ['customers/1', 'customers/2'] }],
    ['customers/1/', [{ results: [
      { customerClient: { id: '1', manager: true, status: 'ENABLED' } },
      { customerClient: { id: '5', descriptiveName: 'Client', currencyCode: 'INR', timeZone: 'Asia/Kolkata', status: 'ENABLED' } },
    ] }]],
    ['customers/2/', { error: { details: [{ errors: [{ errorCode: { authorizationError: 'CUSTOMER_NOT_ENABLED' } }] }] } }, 403],
  ]);
  const { accounts, warnings } = await google.listAccounts({ accessToken: '', refreshToken: 'r' });
  expect(accounts).toMatchObject([{ externalId: '5', managerId: '1', name: 'Client' }]);
  expect(warnings).toEqual(['Account 2: This Google Ads account is not enabled.']);
});

test('keeps currencies apart and leaves today out of the totals', async () => {
  const inr = await account({ lastSyncedAt: new Date() });
  const usd = await account({ currency: 'USD', lastSyncedAt: new Date() });
  await metric(inr, day(0), { spendMicros: 999e6 });
  await metric(inr, day(1));
  await metric(inr, day(8));
  await metric(usd, day(1), { spendMicros: 7e6 });
  const d = await buildDashboard(tenantId, 7);
  expect(d).toMatchObject({ currency: 'INR', currencies: ['INR', 'USD'], totals: { spend: 100 }, previous: { spend: 100 } });
  expect((await buildDashboard(tenantId, 7, 'USD')).totals.spend).toBe(7);
});

test('zero denominators are null, and an unconnected network is null, not zero', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  await metric(a, day(1), { impressions: 0, clicks: 0, results: 0 });
  const d = await buildDashboard(tenantId, 7);
  expect(d.totals).toMatchObject({ ctr: null, cpc: null });
  expect(d.networks[0]!.costPerResult).toBeNull();
  expect(d.series.at(-1)).toEqual({ date: day(1), meta: { spend: 100, impressions: 0, clicks: 0, results: 0 }, google: null, openai: null });
});

test('flags ads that stopped, but not when the data is simply old', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  for (let i = 2; i <= 8; i++) await metric(a, day(i));
  const ids = async () => (await buildDashboard(tenantId, 7)).actions.map((x) => x.id.split('-')[0]);
  expect(await ids()).toContain('stopped');
  await Account.updateOne({ _id: a._id }, { lastSyncedAt: new Date(Date.now() - 2 * 864e5) });
  expect(await ids()).not.toContain('stopped');
});

test('flags a spend jump as something to check', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  for (let i = 2; i <= 8; i++) await metric(a, day(i));
  await metric(a, day(1), { spendMicros: 170e6 });
  const spike = (await buildDashboard(tenantId, 7)).actions.find((x) => x.id.startsWith('spike'));
  expect(spike).toMatchObject({ evidence: 'check', severity: 'warning' });
});

test('the account filter limits every number, and ignores accounts of another business', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  const b = await account({ lastSyncedAt: new Date() });
  await metric(a, day(1));
  await metric(b, day(1), { spendMicros: 40e6, results: 1 });
  const one = await buildDashboard(tenantId, 7, undefined, undefined, [String(b._id)]);
  expect(one).toMatchObject({ totals: { spend: 40 }, selected: [String(b._id)], accounts: [{ spend: 40, results: 1 }], campaigns: [{ spend: 40 }] });
  expect(one.choices).toHaveLength(2);
  const unknown = await buildDashboard(tenantId, 7, undefined, undefined, [String(new Types.ObjectId())]);
  expect(unknown).toMatchObject({ totals: { spend: 140 }, selected: [] });
});

test('insights compare campaigns with the average and stay quiet on tiny samples', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  const add = (campaignId: string, spend: number, results: number, n = 1) => metric(a, day(n), { campaignId, campaignName: campaignId, campaignStatus: 'ACTIVE', spendMicros: spend * 1e6, results });
  await add('cheap', 1000, 20);
  await add('costly', 3000, 12);
  await add('tiny', 10, 1);
  await add('silent', 900, 0);
  await add('cheap', 1000, 16, 8);
  const d = await buildDashboard(tenantId, 7);
  const byId = Object.fromEntries(d.insights.map((i) => [i.id, i]));
  expect(byId['best-meta']!.title).toContain('cheap');
  expect(byId['worst-meta']!.title).toContain('costly');
  expect(byId['silent-meta']!.title).toContain('silent');
  // 33 leads against 16, but spend rose far more than that.
  expect(byId['volume-meta']).toMatchObject({ tone: 'watch', title: 'Leads went up 106%' });
  expect(d.networks[0]).toMatchObject({ previousResults: 16, previousCostPerResult: 62.5 });
});

const adInsight = (date: string, ad: string, adset: string, spend: string, leads: string) => ({
  campaign_id: 'c1', campaign_name: 'C', adset_id: adset, adset_name: `Set ${adset}`, ad_id: ad, ad_name: `Ad ${ad}`, date_start: date,
  spend, impressions: '500', clicks: '10', actions: [{ action_type: 'lead', value: leads }],
});
const jpeg = () => new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });

test('reads ad sets and ads, keeps each picture, and adds up to the same totals', async () => {
  const a = await account({ lastSyncedAt: new Date() });
  const routes: [string, unknown][] = [
    ['/campaigns', { data: [{ id: 'c1', effective_status: 'ACTIVE' }] }],
    ['level=campaign', { data: [insight(day(1), '150')] }],
    ['/ads?', { data: [{ id: 'a1', effective_status: 'ACTIVE', creative: { id: 'k1' } }, { id: 'a2', effective_status: 'PAUSED', creative: { id: 'k2' } }] }],
    ['/adsets?', { data: [{ id: 's1', effective_status: 'ACTIVE' }] }],
    ['level=ad&', { data: [adInsight(day(1), 'a1', 's1', '100', '2'), adInsight(day(1), 'a2', 's1', '50', '1')] }],
    ['/k1?', { id: 'k1', object_type: 'PHOTO', thumbnail_url: 'https://scontent.xx.fbcdn.net/k1.jpg', title: 'Join now' }],
    ['/k2?', { id: 'k2', object_type: 'VIDEO', thumbnail_url: 'https://evil.example.com/k2.jpg' }],
    ['fbcdn.net/k1.jpg', jpeg()],
  ];
  const first = stubFetch(routes);
  await syncAccount(String(a._id));
  // Read before, so campaigns get the usual 28 days. Ads were never read, so they get 90.
  const since = (level: string) => first.mock.calls.map(([u]) => decodeURIComponent(String(u))).filter((u) => u.includes(`level=${level}&`)).map((u) => /"since":"([\d-]+)"/.exec(u)![1]).sort()[0];
  expect([since('campaign'), since('ad')]).toEqual([day(28), day(90)]);
  expect((await Account.findById(a._id))!.adsError).toBeNull();
  expect(await AdMetric.countDocuments()).toBe(2);
  const saved = await Creative.findOne({ creativeId: 'k1' }).select('+image');
  expect([saved!.imageType, saved!.image!.length]).toEqual(['image/jpeg', 7]);
  // A link to any other server is never fetched.
  expect((await Creative.findOne({ creativeId: 'k2' }))!.imageType).toBeNull();

  const d = await buildAds(tenantId, 7);
  expect(d.networks).toEqual([{ network: 'meta', groupLabel: 'Ad sets', resultsLabel: 'Leads', spend: 150, results: 3, costPerResult: 50 }]);
  expect(d.adsets).toMatchObject([{ name: 'Set s1', ads: 2, spend: 150, results: 3, running: true, images: [`/api/ad-images/${saved!._id}`] }]);
  expect(d.ads.map((x) => [x.name, x.running, x.kind, x.costPerResult, x.title])).toEqual([['Ad a1', true, 'image', 50, 'Join now'], ['Ad a2', false, 'video', 50, '']]);
  expect(d.ads[0]!.campaignKey).toBe((await buildDashboard(tenantId, 7)).campaigns[0]!.key);
  // The next sync asks only for the creative that still has no picture.
  jest.restoreAllMocks();
  const asked = stubFetch(routes);
  await syncAccount(String(a._id));
  const urls = asked.mock.calls.map(([u]) => decodeURIComponent(String(u)));
  expect([urls.some((u) => u.includes('/k1?')), urls.some((u) => u.includes('/k2?'))]).toEqual([false, true]);
});

test('when ad details fail, campaign numbers still update and the reason is shown', async () => {
  const a = await account();
  stubFetch([
    ['/campaigns', { data: [] }],
    ['level=campaign', { data: [insight(day(1), '150')] }],
    ['/ads?', { error: { code: 100, message: 'bad field' } }, 400],
    ['/adsets?', { data: [] }],
  ]);
  await syncAccount(String(a._id));
  const after = (await Account.findById(a._id))!;
  expect([after.syncState, after.adsError]).toEqual(['ok', 'Meta rejected the request (code 100).']);
  expect(await Metric.countDocuments()).toBe(1);
  expect((await buildAds(tenantId, 7)).problems).toEqual([{ account: 'Main', message: 'Meta rejected the request (code 100).' }]);
});

test('pictures come only over https from the networks, as real images, and never through a redirect elsewhere', async () => {
  stubFetch([
    ['fbcdn.net/moved', new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } })],
    ['fbcdn.net/page', new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['fbcdn.net/ok', jpeg()],
  ]);
  expect(await downloadPicture('https://evil.example.com/a.jpg')).toBeNull();
  expect(await downloadPicture('https://fbcdn.net.evil.com/a.jpg')).toBeNull();
  expect(await downloadPicture('http://scontent.fbcdn.net/ok')).toBeNull();
  expect(await downloadPicture('https://scontent.fbcdn.net/moved')).toBeNull();
  expect(await downloadPicture('https://scontent.fbcdn.net/page')).toBeNull();
  expect((await downloadPicture('https://scontent.fbcdn.net/ok'))!.type).toBe('image/jpeg');
});

test('sample ads add up exactly to the sample campaigns', async () => {
  const a = await account({ externalId: 'demo-meta-1', isDemo: true });
  await syncAccount(String(a._id));
  const sum = async (m: typeof Metric) => (await m.aggregate([{ $group: { _id: null, s: { $sum: '$spendMicros' }, r: { $sum: '$results' }, c: { $sum: '$clicks' } } }]))[0];
  expect(await sum(AdMetric as unknown as typeof Metric)).toEqual(await sum(Metric));
  const d = await buildAds(tenantId, 30);
  expect(d.ads).toHaveLength(12);
  expect(d.adsets).toHaveLength(6);
  expect(d.ads.every((x) => x.image?.startsWith('/api/ad-images/'))).toBe(true);
});
