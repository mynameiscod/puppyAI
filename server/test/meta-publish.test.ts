import { stubFetch } from './setup';
import { metaPublisher as meta, type NewAdSet, type NewCreative } from '../src/providers/meta-publish';

afterEach(() => jest.restoreAllMocks());

/** The fields of the last thing sent to Meta, with JSON values opened. */
function sent(calls: ReturnType<typeof stubFetch>) {
  const [url, init] = calls.mock.calls.at(-1)! as [string, RequestInit];
  const fields: Record<string, any> = {};
  for (const [k, v] of (init.body as FormData).entries()) {
    try { fields[k] = typeof v === 'string' ? JSON.parse(v) : v; } catch { fields[k] = v; }
  }
  return { url: String(url), init, fields };
}

const account: [string, unknown] = ['/act_7?', { currency: 'INR', min_daily_budget: 9322 }];
const adSet: NewAdSet = {
  name: 'Set', campaignId: '100', goal: 'leads', pageId: '55', dailyBudgetMicros: 500_000_000,
  cities: [{ key: '1035921', radiusKm: 25 }], ageMin: 20, ageMax: 30, gender: 'all', locales: [], advantageAudience: false, where: { placements: [], devices: 'all' as const }, who: { details: [], education: [] }, startAt: null, endAt: null,
};
const creative: NewCreative = {
  name: 'C', pageId: '55', message: 'Text', headline: 'Head', description: 'Desc', cta: 'APPLY_NOW',
  media: { kind: 'image', imageHash: 'abc' }, target: { kind: 'form', leadFormId: '77' },
};

test('campaigns, ad sets and ads are always created paused, with the call signed', async () => {
  const calls = stubFetch([account, ['/campaigns', { id: '100' }], ['/adsets', { id: '200' }], ['/ads', { id: '400' }]]);
  expect(await meta.createCampaign('TOKEN', '7', { name: 'Camp', goal: 'leads', specialAdCategories: [] })).toBe('100');
  const campaign = sent(calls);
  expect(campaign.fields).toMatchObject({ objective: 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false });
  expect(campaign.fields.appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
  expect(campaign.url).not.toContain('TOKEN');
  expect((campaign.init.headers as any).Authorization).toBe('Bearer TOKEN');
  await meta.createCampaign('TOKEN', '7', { name: 'Camp', goal: 'traffic', specialAdCategories: ['EMPLOYMENT'] });
  expect(sent(calls).fields).toMatchObject({ objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', special_ad_categories: ['EMPLOYMENT'] });
  await meta.createAdSet('TOKEN', '7', adSet);
  expect(sent(calls).fields.status).toBe('PAUSED');
  await meta.createAd('TOKEN', '7', { name: 'Ad', adSetId: '200', creativeId: '300' });
  expect(sent(calls).fields).toMatchObject({ adset_id: 200, creative: { creative_id: '300' }, status: 'PAUSED' });
});

test('an ad set sends the budget in paise and the chosen audience', async () => {
  const calls = stubFetch([account, ['/adsets', { id: '200' }]]);
  const startAt = new Date(Date.now() + 86_400_000);
  const endAt = new Date(startAt.getTime() + 7 * 86_400_000);
  await meta.createAdSet('T', '7', { ...adSet, gender: 'women', locales: [46], startAt, endAt });
  const { fields } = sent(calls);
  expect(fields).toMatchObject({
    daily_budget: 50000, billing_event: 'IMPRESSIONS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP', optimization_goal: 'LEAD_GENERATION',
    destination_type: 'ON_AD', promoted_object: { page_id: '55' },
    start_time: Math.floor(startAt.getTime() / 1000), end_time: Math.floor(endAt.getTime() / 1000),
  });
  expect(fields.targeting).toEqual({
    geo_locations: { cities: [{ key: '1035921', radius: 25, distance_unit: 'kilometer' }] },
    age_min: 20, age_max: 30, genders: [2], locales: [46], targeting_automation: { advantage_audience: 0 },
  });
  await meta.createAdSet('T', '7', { ...adSet, goal: 'traffic', cities: [{ key: '1', radiusKm: null }] });
  const traffic = sent(calls).fields;
  expect(traffic.optimization_goal).toBe('LINK_CLICKS');
  expect(traffic).not.toHaveProperty('promoted_object');
  expect(traffic.targeting.geo_locations.cities).toEqual([{ key: '1' }]);
  expect(traffic.targeting).not.toHaveProperty('genders');
});

test('currencies without small units are sent whole', async () => {
  const calls = stubFetch([['/act_7?', { currency: 'JPY', min_daily_budget: 150 }], ['/adsets', { id: '1' }]]);
  await meta.createAdSet('T', '7', adSet);
  expect(sent(calls).fields.daily_budget).toBe(500);
});

test('a wrong budget, period or city list is stopped before anything is created', async () => {
  const calls = stubFetch([account]);
  await expect(meta.createAdSet('T', '7', { ...adSet, dailyBudgetMicros: 93_000_000 })).rejects.toThrow(/at least ₹93\.22 a day/);
  await expect(meta.createAdSet('T', '7', { ...adSet, dailyBudgetMicros: NaN })).rejects.toThrow(/too low/);
  await expect(meta.createAdSet('T', '7', { ...adSet, cities: [] })).rejects.toThrow(/place/);
  await expect(meta.createAdSet('T', '7', { ...adSet, endAt: new Date(Date.now() + 3_600_000) })).rejects.toThrow(/24 hours/);
  await expect(meta.createAdSet('T', '7/../8', adSet)).rejects.toThrow(/not valid/);
  expect(calls.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
});

test('a creative carries a picture or a video, to a lead form or a website', async () => {
  const calls = stubFetch([['/adcreatives', { id: '300' }]]);
  await meta.createCreative('T', '7', creative);
  expect(sent(calls).fields.object_story_spec).toEqual({ page_id: '55', link_data: {
    message: 'Text', name: 'Head', description: 'Desc', link: 'http://fb.me/', image_hash: 'abc',
    call_to_action: { type: 'APPLY_NOW', value: { link: 'http://fb.me/', lead_gen_form_id: '77' } },
  } });
  await meta.createCreative('T', '7', { ...creative, cta: 'CONTACT_US',
    media: { kind: 'video', videoId: '88', thumbnailUrl: 'https://x.fbcdn.net/t.jpg' }, target: { kind: 'link', url: 'https://example.com/' } });
  expect(sent(calls).fields.object_story_spec).toEqual({ page_id: '55', video_data: {
    video_id: '88', image_url: 'https://x.fbcdn.net/t.jpg', message: 'Text', title: 'Head', link_description: 'Desc',
    call_to_action: { type: 'CONTACT_US', value: { link: 'https://example.com/' } },
  } });
  const before = calls.mock.calls.length;
  await expect(meta.createCreative('T', '7', { ...creative, cta: 'CONTACT_US' })).rejects.toThrow(/button/);
  await expect(meta.createCreative('T', '7', { ...creative, cta: 'CALL_NOW', target: { kind: 'link', url: 'https://example.com/' } })).rejects.toThrow(/button/);
  expect(calls.mock.calls).toHaveLength(before);
});

test('previews a draft without creating it, in a request body when the text is long', async () => {
  const frame = { data: [{ body: '<iframe src="https://business.facebook.com/p"></iframe>' }] };
  const calls = stubFetch([['/generatepreviews', frame]]);
  expect(await meta.previewDraft('T', '7', creative)).toMatchObject({ url: 'https://business.facebook.com/p' });
  expect(calls.mock.calls[0]![1]!.method).toBeUndefined();
  await meta.previewDraft('T', '7', { ...creative, message: 'తెలుగు'.repeat(100) });
  expect(sent(calls).fields.method).toBe('get');
});

test('uploads a picture and a video, and waits for Meta to prepare the video', async () => {
  const calls = stubFetch([['/adimages', { images: { bytes: { hash: 'h1' } } }], ['/advideos', { id: '88' }],
    ['/88?', { status: { video_status: 'processing' } }]]);
  expect(await meta.uploadImage('T', '7', { name: 'a.png', data: new Blob(['pic']) })).toBe('h1');
  expect(sent(calls).fields.bytes).toBe(Buffer.from('pic').toString('base64'));
  expect(await meta.uploadVideo('T', '7', { name: 'a.mp4', data: new Blob(['vid']) })).toBe('88');
  const source = sent(calls).fields.source as File;
  expect([source.name, await source.text()]).toEqual(['a.mp4', 'vid']);
  expect((await meta.videoState('T', '88')).state).toBe('processing');
  stubFetch([['/88?', { status: { video_status: 'ready' }, picture: 'https://x.fbcdn.net/t.jpg' }]]);
  expect(await meta.videoState('T', '88')).toEqual({ state: 'ready', thumbnailUrl: 'https://x.fbcdn.net/t.jpg' });
});

test('lists Pages, cities and the lead forms that can still be used', async () => {
  const calls = stubFetch([
    ['/me/accounts', { data: [{ id: '55', name: 'CodeBegun', access_token: 'PAGE' }, { id: '56', name: 'No access' }] }],
    ['/search', { data: [{ key: '1035921', name: 'Hyderabad', region: 'Telangana', country_code: 'IN', country_name: 'India' }] }],
    ['/55/leadgen_forms', { data: [{ id: '77', name: 'Demo', status: 'ACTIVE' }, { id: '78', name: 'Old', status: 'ARCHIVED' }] }],
  ]);
  expect(await meta.listPages('T')).toEqual([{ id: '55', name: 'CodeBegun', token: 'PAGE' }]);
  expect(await meta.searchCities('T', 'Hyderabad')).toEqual([{ key: '1035921', name: 'Hyderabad', region: 'Telangana', country: 'India', kind: 'city', countryCode: 'IN', regionKey: '', city: '', cityKey: '' }]);
  expect(await meta.listLeadForms('PAGE', '55')).toEqual([{ id: '77', name: 'Demo' }]);
  expect((calls.mock.calls.at(-1)![1]!.headers as any).Authorization).toBe('Bearer PAGE');
});

test('previews only from Meta, and reports why an ad was refused', async () => {
  stubFetch([['/300/previews', { data: [{ body: '<iframe src="https://business.facebook.com/p?a=1&amp;b=2" width="320" height="500"></iframe>' }] }],
    ['/301/previews', { data: [{ body: '<iframe src="https://evil.example/p"></iframe>' }] }],
    ['/400?', { effective_status: 'DISAPPROVED', ad_review_feedback: { global: { 'Personal attributes': 'Do not mention age.' } },
      issues_info: [{ error_summary: 'Page problem', error_message: 'Page is not published' }] }]]);
  expect(await meta.preview('T', '300')).toEqual({ url: 'https://business.facebook.com/p?a=1&b=2', width: 320, height: 500 });
  expect(await meta.preview('T', '301')).toBeNull();
  expect(await meta.reviewStatus('T', '400')).toEqual({ status: 'DISAPPROVED', reasons: ['Personal attributes: Do not mention age.', 'Page problem: Page is not published'] });
});

test('Meta’s own explanation is shown, without links, and a failed create is not repeated', async () => {
  const make = () => meta.createCampaign('T', '7', { name: 'C', goal: 'leads', specialAdCategories: [] });
  const calls = stubFetch([['/campaigns', { error: { code: 100, error_user_title: 'Name missing', error_user_msg: 'Add a name. See https://fb.com/x?token=S' } }, 400]]);
  const e = await make().catch((x) => x);
  expect([e.kind, e.message]).toEqual(['rejected', 'Meta did not accept this. Name missing: Add a name. See.']);
  expect(calls).toHaveBeenCalledTimes(1);
  stubFetch([['/campaigns', { error: { code: 200, message: 'secret detail' } }, 403]]);
  await expect(make()).rejects.toMatchObject({ kind: 'permission', message: expect.stringMatching(/permission/) });
  stubFetch([['/campaigns', { error: { code: 190 } }, 401]]);
  await expect(make()).rejects.toMatchObject({ kind: 'reconnect' });
  stubFetch([['/campaigns', {}]]);
  await expect(make()).rejects.toThrow(/Check Ads Manager/);
});
