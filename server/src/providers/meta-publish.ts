import { DETAIL_KINDS, PUBLISH_CTAS, type AdDetailDto, type AdGoal, type AdWhere, type AdWho, type IdeaCta, type PublishCityDto, type PublishLanguageDto } from '@puppy/shared';
import { putWhere, putWho } from '../services/audience';
import { fail, get, getAll, post, previewFrame } from './meta';
import { ProviderError } from './types';

export type PublishGoal = AdGoal;
/** The token acts for the Page. It stays on the server: never send it to the browser or write it to a log. */
export interface PublishPage { id: string; name: string; token: string }
export type PublishCity = PublishCityDto;
export interface LeadForm { id: string; name: string }
/** `data` can be made from bytes, or from a file on disk with fs.openAsBlob, so a video need not fit in memory. */
export interface UploadFile { name: string; data: Blob }
export type SpecialAdCategory =
  | 'EMPLOYMENT' | 'HOUSING' | 'CREDIT' | 'FINANCIAL_PRODUCTS_SERVICES' | 'ISSUES_ELECTIONS_POLITICS' | 'ONLINE_GAMBLING_AND_GAMING';

export interface NewCampaign { name: string; goal: PublishGoal; specialAdCategories: SpecialAdCategory[] }
export interface NewAdSet {
  name: string; campaignId: string; goal: PublishGoal; pageId: string;
  /** Millionths of the ad account's own currency, as everywhere else in Puppy. */
  dailyBudgetMicros: number;
  /** `radiusKm` null means the city itself. `locales` are Meta's language numbers; empty means every language. */
  cities: { key: string; radiusKm: number | null; kind?: 'region' | 'country' | 'zip' }[];
  ageMin: number; ageMax: number; gender: 'all' | 'men' | 'women'; locales: number[];
  /** True lets Meta go beyond the chosen ages and gender when it expects better results. */
  advantageAudience: boolean;
  where: AdWhere; who: AdWho;
  startAt: Date | null; endAt: Date | null;
}
/** Meta keeps cities, states, countries and pincodes in lists of their own. An empty list is left out. */
export function geoOf(places: NewAdSet['cities']): Record<string, unknown[]> {
  const cities = places.filter((p) => !p.kind).map((c) => ({ key: c.key, ...(c.radiusKm !== null && { radius: c.radiusKm, distance_unit: 'kilometer' }) }));
  const regions = places.filter((p) => p.kind === 'region').map((p) => ({ key: p.key })), countries = places.filter((p) => p.kind === 'country').map((p) => p.key);
  const zips = places.filter((p) => p.kind === 'zip').map((p) => ({ key: p.key }));
  return { ...(cities.length && { cities }), ...(regions.length && { regions }), ...(countries.length && { countries }), ...(zips.length && { zips }) };
}
const foundPlace = (r: any): PublishCity => {
  const kind = r.type ?? 'city', text = (v: unknown) => (v ? String(v) : '');
  return {
    key: String(r.key), name: text(r.name), region: text(r.region), country: kind === 'country' ? '' : text(r.country_name ?? r.country_code), kind,
    countryCode: text(kind === 'country' ? r.key : r.country_code), regionKey: text(r.region_id), city: kind === 'zip' ? text(r.primary_city) : '', cityKey: kind === 'zip' ? text(r.primary_city_id) : '',
  };
};
export interface NewCreative {
  name: string; pageId: string;
  message: string; headline: string; description: string; cta: IdeaCta;
  /** Meta requires a cover picture for a video. */
  media: { kind: 'image'; imageHash: string } | { kind: 'video'; videoId: string; thumbnailUrl: string };
  target: { kind: 'form'; leadFormId: string } | { kind: 'link'; url: string };
}
export interface NewAd { name: string; adSetId: string; creativeId: string }
export interface VideoState { state: 'processing' | 'ready' | 'failed'; thumbnailUrl: string | null }
export interface ReviewState { status: string; reasons: string[] }

/**
 * Everything that creates something at an ad network. Kept apart from AdProvider, which only reads.
 * Campaigns, ad sets and ads are always created paused, and nothing here can start one. That is only in meta-control.ts.
 * A create call is never repeated by itself: after a timeout the thing may already exist.
 */
export interface AdPublisher {
  /** The least this ad account may spend in a day, in whole currency (rupees, not paise). */
  minimumDailyBudget(token: string, act: string): Promise<{ currency: string; amount: number }>;
  listPages(token: string): Promise<PublishPage[]>;
  searchCities(token: string, q: string): Promise<PublishCity[]>;
  /** Only the ones Meta knows come back. */
  pincodes(token: string, country: string, codes: string[]): Promise<PublishCity[]>;
  searchLanguages(token: string, q: string): Promise<PublishLanguageDto[]>;
  /** Interests, work, studies and the like that this ad account can aim at. */
  searchDetails(token: string, act: string, q: string): Promise<AdDetailDto[]>;
  listLeadForms(pageToken: string, pageId: string): Promise<LeadForm[]>;
  uploadImage(token: string, act: string, file: UploadFile): Promise<string>;
  uploadVideo(token: string, act: string, file: UploadFile): Promise<string>;
  /** Meta prepares a video after the upload. It can be used in an ad only once it is ready. */
  videoState(token: string, videoId: string): Promise<VideoState>;
  createCampaign(token: string, act: string, campaign: NewCampaign): Promise<string>;
  createAdSet(token: string, act: string, adSet: NewAdSet): Promise<string>;
  createCreative(token: string, act: string, creative: NewCreative): Promise<string>;
  createAd(token: string, act: string, ad: NewAd): Promise<string>;
  /** Meta's preview of an ad that does not exist yet. Creates nothing. */
  previewDraft(token: string, act: string, creative: NewCreative): Promise<{ url: string; width: number; height: number } | null>;
  preview(token: string, creativeId: string): Promise<{ url: string; width: number; height: number } | null>;
  reviewStatus(token: string, adId: string): Promise<ReviewState>;
}

const VIDEO_UPLOAD_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
/** A lead form opens inside the ad, but Meta still wants a link and accepts only this one. */
const FORM_LINK = 'http://fb.me/';
/** Currencies Meta counts in whole units. All others are sent in hundredths, such as paise. */
export const WHOLE_UNITS = new Set(['CLP', 'COP', 'CRC', 'HUF', 'IDR', 'ISK', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);

const reject = (message: string) => new ProviderError('rejected', message);

/** Ids become part of the address, so anything but digits is refused. */
export function num(id: string): string {
  if (!/^\d{1,30}$/.test(id)) throw reject('One of the Meta ids is not valid.');
  return id;
}

/** Meta writes `error_user_msg` for people to read. Links are removed because they can carry tokens. */
export function refuse(status: number, body: any): never {
  try {
    fail(status, body);
  } catch (e) {
    if (!(e instanceof ProviderError) || (e.kind !== 'rejected' && e.kind !== 'permission')) throw e;
    const said = [body?.error?.error_user_title, body?.error?.error_user_msg].filter((t) => typeof t === 'string' && t.trim())
      .map((t: string) => t.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().replace(/[.:]$/, '')).join(': ').slice(0, 400);
    if (said) throw new ProviderError(e.kind, `Meta did not accept this. ${said}.`);
    if (e.kind === 'permission') throw new ProviderError('permission', 'This Meta login does not have permission to do this with that ad account or Page.');
    throw e;
  }
}

type Value = string | number | boolean | Blob | object;
export function form(fields: Record<string, Value | undefined>): FormData {
  const out = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined) out.set(name, value instanceof Blob ? value : typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  return out;
}

async function create(path: string, fields: Record<string, Value | undefined>, token: string): Promise<string> {
  const { id } = await post(path, form(fields), token, refuse);
  if (!id) throw reject('Meta did not confirm that this was created. Check Ads Manager before trying again.');
  return String(id);
}

/** The account's own minimum, in the unit Meta counts in. */
async function budgetRule(token: string, act: string): Promise<{ currency: string; perUnit: number; least: number }> {
  const account = await get(`/act_${act}`, { fields: 'currency,min_daily_budget' }, token, refuse);
  const currency = String(account.currency ?? '');
  if (!/^[A-Z]{3}$/.test(currency)) throw reject('Meta did not say which currency this ad account uses.');
  const perUnit = WHOLE_UNITS.has(currency) ? 1 : 100;
  return { currency, perUnit, least: Math.max(1, Number(account.min_daily_budget) || 0) };
}

/** Turns millionths into the unit Meta wants, after checking the account's own minimum. */
async function dailyBudget(token: string, act: string, micros: number): Promise<number> {
  const { currency, perUnit, least } = await budgetRule(token, act);
  const amount = Math.round((micros * perUnit) / 1e6);
  // Written so that a missing or broken number is refused too.
  if (!(amount >= least)) {
    const shown = new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(least / perUnit);
    throw reject(`The daily budget is too low. Meta needs at least ${shown} a day for this ad account.`);
  }
  return amount;
}

/** What the ad says and shows, in Meta's words. */
function storyOf(c: NewCreative): object {
  const { target, media } = c;
  if (!PUBLISH_CTAS[target.kind === 'form' ? 'leads' : 'traffic'].includes(c.cta)) {
    throw reject('Meta does not accept this button for this kind of ad. Choose another button, such as Learn more.');
  }
  const link = target.kind === 'form' ? FORM_LINK : target.url;
  const call_to_action = { type: c.cta, value: target.kind === 'form' ? { link, lead_gen_form_id: num(target.leadFormId) } : { link } };
  return { page_id: num(c.pageId), ...(media.kind === 'image'
    ? { link_data: { message: c.message, name: c.headline, description: c.description, link, image_hash: media.imageHash, call_to_action } }
    : { video_data: { video_id: num(media.videoId), image_url: media.thumbnailUrl, message: c.message, title: c.headline, link_description: c.description, call_to_action } }) };
}

export const metaPublisher: AdPublisher = {
  async minimumDailyBudget(token, act) {
    const { currency, perUnit, least } = await budgetRule(token, num(act));
    return { currency, amount: least / perUnit };
  },

  async listPages(token) {
    const rows = await getAll('/me/accounts', { fields: 'id,name,access_token', limit: '100' }, token, refuse);
    // Without a token Puppy cannot act for the Page, so it is not offered.
    return rows.filter((r) => r.access_token).map((r) => ({ id: String(r.id), name: String(r.name ?? ''), token: String(r.access_token) }));
  },

  async searchCities(token, q) {
    const { data } = await get('/search', { type: 'adgeolocation', location_types: '["city","region","country","zip"]', q, limit: '25' }, token, refuse);
    return (data ?? []).filter((r: any) => [undefined, 'city', 'region', 'country', 'zip'].includes(r.type)).map(foundPlace);
  },

  async pincodes(token, country, codes) {
    const { data } = await get('/search', { type: 'adgeolocationmeta', zips: JSON.stringify(codes.map((c) => `${country}:${c}`)) }, token, refuse);
    return Object.values(data?.zips ?? {}).filter((r: any) => r?.key).map((r: any) => foundPlace({ ...r, type: 'zip' }));
  },

  async searchDetails(token, act, q) {
    const { data } = await get(`/act_${num(act)}/targetingsearch`, { q, limit: '40' }, token, refuse);
    const count = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
    return (data ?? []).filter((r: any) => r?.id && Object.hasOwn(DETAIL_KINDS, r.type))
      .map((r: any): AdDetailDto => ({ id: String(r.id), name: String(r.name ?? r.id), kind: r.type, least: count(r.audience_size_lower_bound), most: count(r.audience_size_upper_bound) }));
  },

  async searchLanguages(token, q) {
    const { data } = await get('/search', { type: 'adlocale', q, limit: '25' }, token, refuse);
    return (data ?? []).map((r: any) => ({ key: Number(r.key), name: String(r.name ?? '') })).filter((r: PublishLanguageDto) => r.key > 0);
  },

  async listLeadForms(pageToken, pageId) {
    const rows = await getAll(`/${num(pageId)}/leadgen_forms`, { fields: 'id,name,status', limit: '100' }, pageToken, refuse);
    return rows.filter((r) => !r.status || r.status === 'ACTIVE').map((r) => ({ id: String(r.id), name: String(r.name ?? '') }));
  },

  async uploadImage(token, act, file) {
    const bytes = Buffer.from(await file.data.arrayBuffer()).toString('base64');
    const { images } = await post(`/act_${num(act)}/adimages`, form({ bytes, name: file.name }), token, refuse);
    const hash = (Object.values(images ?? {})[0] as any)?.hash;
    if (!hash) throw reject('Meta did not save this picture.');
    return String(hash);
  },

  async uploadVideo(token, act, file) {
    const body = form({ name: file.name });
    body.set('source', file.data, file.name);
    const { id } = await post(`/act_${num(act)}/advideos`, body, token, refuse, VIDEO_UPLOAD_MS);
    if (!id) throw reject('Meta did not save this video.');
    return String(id);
  },

  async videoState(token, videoId) {
    const { status, picture } = await get(`/${num(videoId)}`, { fields: 'status,picture' }, token, refuse);
    const said = status?.video_status;
    return { state: said === 'ready' ? 'ready' : said === 'error' || said === 'expired' ? 'failed' : 'processing', thumbnailUrl: picture ?? null };
  },

  createCampaign: async (token, act, c) => create(`/act_${num(act)}/campaigns`, {
    name: c.name, objective: c.goal === 'leads' ? 'OUTCOME_LEADS' : 'OUTCOME_TRAFFIC', buying_type: 'AUCTION', status: 'PAUSED',
    special_ad_categories: c.specialAdCategories,
    // Required since v24 when the budget is on the ad set. True would let Meta move money between ad sets.
    is_adset_budget_sharing_enabled: false,
  }, token),

  async createAdSet(token, act, s) {
    if (!s.cities.length) throw reject('Choose at least one place.');
    const from = Math.max(s.startAt?.getTime() ?? 0, Date.now());
    if (s.endAt && s.endAt.getTime() - from < DAY_MS) throw reject('With a daily budget, the ad must run for at least 24 hours.');
    const seconds = (d: Date | null) => (d ? Math.floor(d.getTime() / 1000) : undefined);
    const more = {};
    putWhere(more, s.where); putWho(more, s.who);
    const daily_budget = await dailyBudget(token, num(act), s.dailyBudgetMicros);
    return create(`/act_${act}/adsets`, {
      name: s.name, campaign_id: num(s.campaignId), daily_budget, status: 'PAUSED',
      billing_event: 'IMPRESSIONS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      optimization_goal: s.goal === 'leads' ? 'LEAD_GENERATION' : 'LINK_CLICKS',
      // Only a lead form ad set is tied to the Page. A website one takes its Page from the creative.
      ...(s.goal === 'leads' && { destination_type: 'ON_AD', promoted_object: { page_id: num(s.pageId) } }),
      targeting: {
        geo_locations: geoOf(s.cities),
        ...more,
        age_min: s.ageMin, age_max: s.ageMax,
        ...(s.gender !== 'all' && { genders: [s.gender === 'men' ? 1 : 2] }),
        ...(s.locales.length && { locales: s.locales }),
        // Meta wants this said either way. Off means it keeps to the ages and gender the owner chose.
        targeting_automation: { advantage_audience: s.advantageAudience ? 1 : 0 },
      },
      start_time: seconds(s.startAt), end_time: seconds(s.endAt),
    }, token);
  },

  createCreative: async (token, act, c) => create(`/act_${num(act)}/adcreatives`, { name: c.name, object_story_spec: storyOf(c) }, token),

  createAd: async (token, act, a) => create(`/act_${num(act)}/ads`, {
    name: a.name, adset_id: num(a.adSetId), creative: { creative_id: num(a.creativeId) }, status: 'PAUSED',
  }, token),

  async previewDraft(token, act, c) {
    const path = `/act_${num(act)}/generatepreviews`;
    const params = { creative: JSON.stringify({ object_story_spec: storyOf(c) }), ad_format: 'MOBILE_FEED_STANDARD' };
    // Telugu or Hindi text can make the address too long. Meta then takes the same read in a request body.
    const long = encodeURIComponent(params.creative).length > 1500;
    return previewFrame(long ? await post(path, form({ ...params, method: 'get' }), token, refuse) : await get(path, params, token, refuse));
  },

  preview: async (token, creativeId) => previewFrame(await get(`/${num(creativeId)}/previews`, { ad_format: 'MOBILE_FEED_STANDARD' }, token, refuse)),

  async reviewStatus(token, adId) {
    const ad = await get(`/${num(adId)}`, { fields: 'effective_status,ad_review_feedback,issues_info' }, token, refuse);
    const feedback = Object.entries(ad.ad_review_feedback?.global ?? {}).map(([policy, why]) => `${policy}: ${why}`);
    const issues = (ad.issues_info ?? []).map((i: any) => [i.error_summary, i.error_message].filter(Boolean).join(': ')).filter(Boolean);
    return { status: String(ad.effective_status ?? ''), reasons: [...feedback, ...issues] };
  },
};
