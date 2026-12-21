import { clearDb, startDb, stopDb, stubFetch } from './setup';
import { existsSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { Types } from 'mongoose';

jest.mock('../src/jobs/queue', () => ({ queueSync: jest.fn(async () => undefined), queueCompetitors: jest.fn(async () => undefined) }));
import { createApp } from '../src/app';
import { env, savedKeys } from '../src/env';
import { queueCompetitors } from '../src/jobs/queue';
import { signIn } from '../src/middleware/auth';
import { CompetitorAd, User, Watch } from '../src/models';
import { summarize, type CompetitorAdDto } from '@puppy/shared';
import { downloadMedia, findCities, findLanguage, parseGoogleAd, parseMetaAd, runCompetitors, runWatch, saveMedia } from '../src/services/competitors';

const app = createApp();
beforeAll(startDb);
afterAll(stopDb);
beforeEach(() => savedKeys.set('SEARCHAPI_KEY', 'test-searchapi-key-123'));
afterEach(async () => { jest.restoreAllMocks(); (queueCompetitors as jest.Mock).mockClear(); savedKeys.clear(); await clearDb(); });

async function userOf(role: 'owner' | 'viewer', tenantId = new Types.ObjectId()) {
  const user = await User.create({ tenantId, name: role, email: `${new Types.ObjectId()}@example.com`, passwordHash: 'x', role });
  let token = '';
  signIn({ cookie: (_n: string, v: string) => { token = v; } } as any, user);
  return { agent: request.agent(app).set('X-Puppy', '1').set('Cookie', `puppy_session=${token}`) as any, tenantId };
}

const metaAd = (id: string, over: Record<string, unknown> = {}) => ({
  ad_archive_id: id, page_id: '55', is_active: true, start_date: '2026-09-01T07:00:00Z', end_date: '2026-12-20T07:00:00Z',
  collation_count: 4, publisher_platform: ['FACEBOOK', 'INSTAGRAM'],
  snapshot: {
    page_name: 'Rival Academy', body: { text: 'Join our full stack course in Ameerpet. Free demo class!' }, title: 'Get placed', cta_text: 'Learn more', link_url: 'https://rival.example',
    display_format: 'VIDEO', videos: [{ video_sd_url: 'https://video.xx.fbcdn.net/v.mp4', video_preview_image_url: 'https://scontent.xx.fbcdn.net/p.jpg' }], images: [], cards: [],
  },
  ...over,
});

test('reads a Meta ad: format, dates, versions, platforms, language and city', () => {
  const a = parseMetaAd(metaAd('1'))!;
  expect(a).toMatchObject({ source: 'meta', externalId: '1', advertiser: 'Rival Academy', format: 'video', versions: 4, platforms: ['facebook', 'instagram'], active: true });
  expect(a.mediaUrls).toEqual([{ kind: 'video', url: 'https://video.xx.fbcdn.net/v.mp4', alt: '' }, { kind: 'image', url: 'https://scontent.xx.fbcdn.net/p.jpg', alt: '' }]);
  const carousel = parseMetaAd(metaAd('2', { snapshot: { body: 'x', display_format: 'CAROUSEL', cards: [{ body: 'one', original_image_url: 'https://s.fbcdn.net/1.jpg' }, { body: 'two' }] } }))!;
  expect([carousel.format, carousel.body, carousel.mediaUrls]).toEqual(['carousel', 'x', [{ kind: 'image', url: 'https://s.fbcdn.net/1.jpg', alt: '' }]]);
  expect(parseMetaAd({})).toBeNull();
  expect(findLanguage('ఫుల్ స్టాక్ కోర్స్ లో చేరండి, free demo')).toBe('te');
  expect(findLanguage('फ्री डेमो क्लास अभी जुड़ें')).toBe('hi');
  expect(findLanguage('Free demo class')).toBe('en');
  expect(findCities('Classes at KPHB and online from Bangalore')).toEqual(['Hyderabad', 'Bengaluru']);
});

test('reads a Google ad, and counts it as running only if shown in the last two days', () => {
  const now = new Date('2026-12-21T00:00:00Z');
  const g = (last: string) => parseGoogleAd({ id: 'CR1', advertiser: { id: 'AR9', name: 'Rival' }, format: 'image', first_shown_datetime: '2026-10-01T00:00:00Z', last_shown_datetime: last, image: { link: 'https://tpc.googlesyndication.com/i.png' }, details_link: 'https://adstransparency.google.com/x' }, now)!;
  expect(g('2026-12-20T10:00:00Z')).toMatchObject({ source: 'google', advertiser: 'Rival', format: 'image', active: true, mediaUrls: [{ kind: 'image', url: 'https://tpc.googlesyndication.com/i.png' }] });
  expect(g('2026-12-01T10:00:00Z').active).toBe(false);
});

test('a search reads up to 3 pages, keeps history without duplicates, and sends the right filters', async () => {
  const tenantId = new Types.ObjectId();
  const w = await Watch.create({ tenantId, kind: 'keyword', value: 'full stack course', mediaType: 'video', languages: ['en', 'te'] });
  const calls = stubFetch([
    ['next_page_token=p2', { ads: [metaAd('2')], pagination: { next_page_token: 'p3' } }],
    ['next_page_token=p3', { ads: [metaAd('3')], pagination: { next_page_token: 'p4' } }],
    ['engine=meta_ad_library', { ads: [metaAd('1'), { bad: true }], pagination: { next_page_token: 'p2' } }],
  ]);
  expect(await runWatch(w, new Date('2026-12-10T00:00:00Z'))).toBe(3);
  const url = decodeURIComponent(String(calls.mock.calls[0]![0]));
  for (const part of ['country=IN', 'q=full+stack+course', 'media_type=video', 'content_languages=en,te', 'active_status=all']) expect(url).toContain(part);
  expect(calls.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer test-searchapi-key-123' } });
  expect(url).not.toContain('test-searchapi-key');
  expect(calls).toHaveBeenCalledTimes(3);
  await runWatch(w, new Date('2026-12-11T00:00:00Z'));
  expect(await CompetitorAd.countDocuments()).toBe(3);
  const one = (await CompetitorAd.findOne({ externalId: '1' }))!;
  expect([one.firstSeenAt.toISOString(), one.lastSeenAt.toISOString(), one.cities, one.watchIds.length]).toEqual(['2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z', ['Hyderabad'], 1]);
});

test('after the first full read, a run costs 1 search: one page of the newest ads', async () => {
  const tenantId = new Types.ObjectId();
  await Watch.create({ tenantId, kind: 'keyword', value: 'java course', adsFound: 40, lastRunAt: new Date() });
  const calls = stubFetch([['engine=meta_ad_library', { ads: [metaAd('9', { snapshot: { page_name: 'R', body: 'Hi' } })], pagination: { next_page_token: 'more' } }]]);
  await runCompetitors(tenantId);
  expect(calls).toHaveBeenCalledTimes(1);
  expect(decodeURIComponent(String(calls.mock.calls[0]![0]))).toContain('sort_by=most_recent');
  // A new item still gets the full first read.
  await Watch.create({ tenantId, kind: 'keyword', value: 'python course' });
  calls.mockClear();
  await runCompetitors(tenantId);
  const urls = calls.mock.calls.map((c) => decodeURIComponent(String(c[0])));
  expect(urls.filter((u) => u.includes('python')).length).toBe(3);
  expect(urls.filter((u) => u.includes('python')).every((u) => u.includes('sort_by=impressions_high_to_low'))).toBe(true);
  expect(urls.filter((u) => u.includes('java')).length).toBe(1);
});

test('a picture that fails is fetched from the smaller copy, and a missing video is tried again later', async () => {
  const tenantId = new Types.ObjectId();
  const [img, vid] = await CompetitorAd.create([
    { tenantId, source: 'meta', externalId: 'i', format: 'image', firstSeenAt: new Date(), lastSeenAt: new Date(), mediaUrls: [{ kind: 'image', url: 'https://scontent-mia3-1.xx.fbcdn.net/big.jpg', alt: 'https://scontent.xx.fbcdn.net/small.jpg' }] },
    { tenantId, source: 'meta', externalId: 'v', format: 'video', firstSeenAt: new Date(), lastSeenAt: new Date(), mediaUrls: [{ kind: 'video', url: 'https://video.xx.fbcdn.net/v.mp4' }, { kind: 'image', url: 'https://scontent.xx.fbcdn.net/poster.jpg' }] },
  ]);
  const jpg = () => new Response(Buffer.from('jpg'), { headers: { 'content-type': 'image/jpeg' } });
  // The big picture's server cannot be reached, and the video fails both times.
  stubFetch([['small.jpg', jpg()], ['poster.jpg', jpg()], ['v.mp4', new Response('busy', { status: 503 })]]);
  await saveMedia(tenantId);
  expect((await CompetitorAd.findById(img!._id))!.media.map((m) => m.kind)).toEqual(['image']);
  const half = (await CompetitorAd.findById(vid!._id))!;
  expect([half.media.map((m) => m.kind), half.mediaTries]).toEqual([['image'], 1]);
  // Within the hour nothing is tried again; after it, only the missing video is fetched.
  jest.restoreAllMocks();
  const calls = stubFetch([['v.mp4', new Response(Buffer.alloc(10, 1), { headers: { 'content-type': 'video/mp4' } })]]);
  await saveMedia(tenantId);
  expect(calls).not.toHaveBeenCalled();
  await CompetitorAd.updateOne({ _id: vid!._id }, { mediaTriedAt: new Date(Date.now() - 2 * 3600e3) });
  await saveMedia(tenantId);
  expect(calls).toHaveBeenCalledTimes(1);
  expect((await CompetitorAd.findById(vid!._id))!.media.map((m) => m.kind).sort()).toEqual(['image', 'video']);
});

test("a competitor's page is read 10 pages deep the first time", async () => {
  const tenantId = new Types.ObjectId();
  await Watch.create({ tenantId, kind: 'meta_page', value: '12345', label: 'Rival' });
  let n = 0;
  const calls = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ads: [metaAd(String(++n), { snapshot: { page_name: 'R', body: 'Hi' } })], pagination: { next_page_token: `p${n}` } })));
  await runCompetitors(tenantId);
  expect(calls).toHaveBeenCalledTimes(10);
  expect(decodeURIComponent(String(calls.mock.calls[0]![0]))).toContain('page_id=12345');
  expect((await Watch.findOne())!.adsFound).toBe(10);
});

test('the summary compares ads that ran 30+ days with the rest, and ranks the winners', () => {
  const ad = (id: string, days: number, over: Partial<CompetitorAdDto> = {}): CompetitorAdDto => ({
    id, source: 'meta', advertiser: 'A', advertiserId: '1', format: 'image', body: 'Learn java', title: '', cta: 'Learn more', link: '', startDate: null, endDate: null,
    active: true, daysRunning: days, versions: 1, platforms: ['facebook'], language: 'en', cities: [], video: null, image: null, sourceLink: null, watches: [], firstSeenAt: '', lastSeenAt: '', ...over,
  });
  const winners = [0, 1, 2, 3, 4, 5].map((i) => ad(`w${i}`, 40 + i * 20, { format: 'video', body: 'Free demo class. 100% placement help in Ameerpet', cities: ['Hyderabad'], advertiser: i < 4 ? 'Rival' : 'Other' }));
  winners[5] = { ...winners[5]!, versions: 8, platforms: ['facebook', 'instagram'] };
  const rest = [0, 1, 2, 3, 4, 5].map((i) => ad(`r${i}`, 5, { body: 'Join now' }));
  const s = summarize([...winners, ...rest, ad('x', 0, { daysRunning: null })]);
  expect([s.total, s.winners, s.rest, s.proven, s.enough]).toEqual([12, 6, 6, 3, true]);
  const row = (group: string, key: string) => s.groups.find((g) => g.id === group)!.rows.find((r) => r.key === key)!;
  expect([row('format', 'video').winners, row('format', 'video').rest]).toEqual([1, 0]);
  expect(row('offer', 'Free demo or class')).toMatchObject({ winnerCount: 6, restCount: 0 });
  expect(row('city', 'Hyderabad').winners).toBe(1);
  expect(s.findings.map((f) => f.label)).toEqual(expect.arrayContaining(['Video', 'Picture', 'Free demo or class', 'Placement help']));
  expect(s.findings.find((f) => f.label === 'Picture')!.more).toBe(false);
  // The 140-day ad with 8 versions on two apps is first.
  expect(s.top[0]!.ad.id).toBe('w5');
  expect(s.top[0]!.reasons).toEqual(['Running 140 days', '8 versions', 'Still running', 'On Facebook, Instagram']);
  expect(s.advertisers[0]).toEqual({ name: 'Rival', winners: 4, proven: 1, total: 4 });
  expect(summarize(winners.slice(0, 3)).findings).toEqual([]);
});

test('a refused key stops the run and shows why, without touching other items', async () => {
  const tenantId = new Types.ObjectId();
  await Watch.create({ tenantId, kind: 'keyword', value: 'java' });
  await Watch.create({ tenantId, kind: 'keyword', value: 'python' });
  stubFetch([['searchapi.io', { error: 'Invalid API key' }, 401]]);
  await runCompetitors(tenantId);
  expect((await Watch.find().sort({ value: 1 })).map((w) => w.lastError)).toEqual(['SearchAPI.io did not accept the key. Check it on the Setup page.', null]);
});

test('media is copied only from Meta or Google, as the right type, within the size limit', async () => {
  const dir = path.resolve(env.mediaDir, 'dl');
  await require('node:fs/promises').mkdir(dir, { recursive: true });
  const file = (type: string, bytes = 10) => new Response(Buffer.alloc(bytes, 1), { headers: { 'content-type': type } });
  stubFetch([
    ['fbcdn.net/ok.mp4', file('video/mp4')],
    ['fbcdn.net/fake.mp4', file('text/html')],
    ['fbcdn.net/pic-as-video', file('image/jpeg')],
    ['fbcdn.net/huge.jpg', file('image/jpeg', 6 * 1024 * 1024)],
    ['fbcdn.net/moved', new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/x' } })],
  ]);
  expect(await downloadMedia('https://video.xx.fbcdn.net/ok.mp4', path.join(dir, 'a'), 'video')).toEqual({ type: 'video/mp4', size: 10 });
  expect(existsSync(path.join(dir, 'a'))).toBe(true);
  for (const [url, kind] of [['https://video.xx.fbcdn.net/fake.mp4', 'video'], ['https://s.fbcdn.net/pic-as-video', 'video'], ['https://s.fbcdn.net/huge.jpg', 'image'], ['https://s.fbcdn.net/moved', 'image'], ['https://evil.example.com/x.jpg', 'image'], ['http://s.fbcdn.net/ok.mp4', 'video']] as const) {
    expect(await downloadMedia(url, path.join(dir, 'b'), kind)).toBeNull();
  }
  expect(existsSync(path.join(dir, 'b'))).toBe(false);
  expect(existsSync(path.join(dir, 'b.part'))).toBe(false);
});

test('owners follow and remove items, viewers only look, and nobody sees another workspace', async () => {
  const { agent: owner, tenantId } = await userOf('owner');
  const { agent: viewer } = await userOf('viewer', tenantId);
  const { agent: stranger } = await userOf('owner');
  await viewer.post('/api/competitors/watches').send({ kind: 'keyword', value: 'java course' }).expect(403);
  await owner.post('/api/competitors/watches').send({ kind: 'meta_page', value: 'not a page id!' }).expect(400);
  await owner.post('/api/competitors/watches').send({ kind: 'keyword', value: 'java', languages: ['xx'] }).expect(400);
  const { body: w } = await owner.post('/api/competitors/watches').send({ kind: 'keyword', value: 'java course', languages: ['te'] }).expect(201);
  expect(queueCompetitors).toHaveBeenCalledTimes(1);
  await owner.post('/api/competitors/watches').send({ kind: 'keyword', value: 'java course' }).expect(409);

  // An ad found by this item, with a saved picture.
  stubFetch([
    ['engine=meta_ad_library', { ads: [metaAd('1', { snapshot: { page_name: 'R', body: 'Hi', images: [{ original_image_url: 'https://s.fbcdn.net/i.jpg' }] } })] }],
    ['s.fbcdn.net/i.jpg', new Response(Buffer.from('jpg'), { headers: { 'content-type': 'image/jpeg' } })],
  ]);
  await runWatch((await Watch.findById(w.id))!);
  await saveMedia(tenantId);
  const { body: list } = await viewer.get('/api/competitors').expect(200);
  expect(list).toMatchObject({ ready: true, watches: [{ label: 'java course', languages: ['te'] }], ads: [{ advertiser: 'R', format: 'image', versions: 4 }] });
  const media = list.ads[0].image as string;
  expect((await viewer.get(media).expect(200)).headers['content-type']).toBe('image/jpeg');
  await stranger.get(media).expect(404);
  expect((await stranger.get('/api/competitors')).body).toMatchObject({ watches: [], ads: [] });
  await stranger.delete(`/api/competitors/watches/${w.id}`).expect(404);

  const file = path.resolve(env.mediaDir, String(tenantId), (await CompetitorAd.findOne())!.media[0]!.file!);
  expect(existsSync(file)).toBe(true);
  await owner.delete(`/api/competitors/watches/${w.id}`).expect(200);
  expect([await Watch.countDocuments(), await CompetitorAd.countDocuments(), existsSync(file)]).toEqual([0, 0, false]);
});

test('a manual run waits 15 minutes after the last one', async () => {
  const { agent, tenantId } = await userOf('owner');
  await agent.post('/api/competitors/run').expect(400);
  await Watch.create({ tenantId, kind: 'keyword', value: 'java', lastRunAt: new Date(Date.now() - 5 * 60_000) });
  await agent.post('/api/competitors/run').expect(429);
  await Watch.updateOne({}, { lastRunAt: new Date(Date.now() - 20 * 60_000) });
  await agent.post('/api/competitors/run').expect(202);
});

test('without a key, the page says so instead of failing', async () => {
  savedKeys.clear();
  const { agent } = await userOf('owner');
  expect((await agent.get('/api/competitors')).body.ready).toBe(false);
  expect((await agent.get('/api/competitors/find?kind=meta_page&q=rival')).status).toBe(409);
});
