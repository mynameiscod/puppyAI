import { createHash } from 'node:crypto';
import type { PublishGoalDto, PublishPlaceDto } from '@puppy/shared';
import { one } from './openai-control';
import { get, getAll, post } from './openai';
import { ProviderError } from './types';

/** Creating and changing ChatGPT ads. Every call follows an owner's approval, and everything new is created paused. */
const PREVIEW_HOST = 'ads.openai.com';
const COUNTRY = 'country:';
const micros = (amount: number) => Math.round(amount * 1e6);
const unix = (d: Date) => Math.floor(d.getTime() / 1000);

function idOf(r: any): string {
  if (typeof r?.id !== 'string' || !r.id) throw new ProviderError('temporary', 'ChatGPT Ads did not say what it created.');
  return r.id;
}
/** The same request gets the same key, so OpenAI answers a repeat with what it already made. */
const create = async (key: string, path: string, scope: string, body: object) =>
  idOf(await post(path, key, body, { 'Idempotency-Key': createHash('sha256').update(`${scope}${path}${JSON.stringify(body)}`).digest('hex') }));

/** An owner can choose whole countries that OpenAI names by code, next to places that have an id. */
function locations(places: PublishPlaceDto[]) {
  const countries = places.filter((p) => p.id.startsWith(COUNTRY)).map((p) => p.id.slice(COUNTRY.length));
  const include = places.filter((p) => !p.id.startsWith(COUNTRY)).map((p) => ({ id: p.id }));
  return { ...(countries.length && { countries }), ...(include.length && { include }) };
}
const countryName = (code: string) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code; } catch { return code; } };

/** With an amount OpenAI aims for that average cost. Without one it gets as many as it can from the daily budget. */
const bidding = (conversions: boolean, amount: number) => ({
  billing_event_type: 'click',
  ...(amount ? { strategy: conversions ? 'target_cpa' : 'target_cpc', target_micros: micros(amount) } : { strategy: conversions ? 'maximize_conversions' : 'maximize_clicks' }),
});

export interface NewCampaign { name: string; dailyBudget: number; places: PublishPlaceDto[]; goalId: string; startAt: Date | null; endAt: Date | null; tags: string | null }
export interface ChatCard { title: string; body: string; link: string; fileId: string }

const placeFrom = (r: any): PublishPlaceDto => ({ id: String(r.id), name: String(r.canonical_name || r.name) });

export const openaiPublisher = {
  async places(key: string, q: string): Promise<PublishPlaceDto[]> {
    const { results } = await get('/geo_lookup/search', [['q', q], ['limit', '20']], key);
    return (Array.isArray(results) ? results : []).filter((r: any) => r?.id).map(placeFrom);
  },

  /** OpenAI looks up one at a time. The same code can exist in several countries. */
  async pincodes(key: string, country: string, codes: string[]): Promise<{ code: string; place: PublishPlaceDto }[]> {
    const out: { code: string; place: PublishPlaceDto }[] = [];
    for (let i = 0; i < codes.length; i += 5) {
      out.push(...(await Promise.all(codes.slice(i, i + 5).map(async (code) => {
        const { results } = await get('/geo_lookup/search', [['q', code], ['limit', '100']], key);
        const hit = (Array.isArray(results) ? results : []).find((r: any) => r?.id && String(r.name) === code && r.country_code === country);
        return hit ? [{ code, place: placeFrom(hit) }] : [];
      }))).flat());
    }
    return out;
  },

  /** What a campaign can aim for besides clicks. OpenAI accepts only its standard events. */
  async goals(key: string): Promise<PublishGoalDto[]> {
    return (await getAll('/conversions/event_settings', [['limit', '100']], key))
      .filter((r) => r?.id && !r.archived && !r.custom_event_name && r.event_type !== 'custom').map((r) => ({ id: String(r.id), name: String(r.name || r.event_type) }));
  },

  async upload(key: string, file: { name: string; data: Blob }): Promise<string> {
    const form = new FormData();
    form.set('file', file.data, file.name);
    const { file_id: id } = await post('/upload', key, form);
    if (typeof id !== 'string' || !id) throw new ProviderError('temporary', 'ChatGPT Ads did not accept the picture.');
    return id;
  },

  createCampaign: (key: string, scope: string, c: NewCampaign) => create(key, '/campaigns', scope, {
    name: c.name, status: 'paused', bidding_type: c.goalId ? 'conversions' : 'clicks', ...(c.goalId && { conversion_event_setting_ids: [c.goalId] }),
    budget: { daily_spend_limit_micros: micros(c.dailyBudget) }, targeting: { locations: locations(c.places) },
    ...(c.startAt && { start_time: unix(c.startAt) }), ...(c.endAt && { end_time: unix(c.endAt) }),
    ...(c.tags && { landing_page_configuration: { query_string_template: c.tags } }),
  }),

  createAdGroup: (key: string, scope: string, g: { campaignId: string; name: string; hints: string[]; conversions: boolean; bid: number }) => create(key, '/ad_groups', scope, {
    campaign_id: g.campaignId, name: g.name, status: 'paused', ...(g.hints.length && { context_hints: g.hints }), bidding_config: bidding(g.conversions, g.bid),
  }),

  createAd: (key: string, scope: string, a: { adGroupId: string; name: string; card: ChatCard }) => create(key, '/ads', scope, {
    ad_group_id: a.adGroupId, name: a.name, status: 'paused',
    creative: { type: 'chat_card', title: a.card.title, body: a.card.body, target_url: a.card.link, file_id: a.card.fileId },
  }),

  /** Only for an ad that exists. OpenAI answers with an iframe whose address works for a day. */
  async preview(key: string, adId: string): Promise<{ url: string; width: number; height: number } | null> {
    const html = String((await post(`/ads/${adId}/preview`, key))?.data?.[0]?.body ?? '');
    const src = /src="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&');
    if (!src || !URL.canParse(src)) return null;
    const url = new URL(src);
    if (url.protocol !== 'https:' || url.hostname !== PREVIEW_HOST) return null;
    const size = (name: string) => Number(new RegExp(`${name}="(\\d+)"`).exec(html)?.[1]) || null;
    return { url: url.href, width: size('width') ?? 390, height: size('height') ?? 320 };
  },

  readAd: (key: string, adId: string) => one(key, 'ad', adId),
  read: one,
  countryPlaces: (codes: unknown): PublishPlaceDto[] => (Array.isArray(codes) ? codes : []).map((c) => ({ id: `${COUNTRY}${c}`, name: countryName(String(c)) })),
  locations,
  async update(key: string, level: 'campaign' | 'adset' | 'ad', id: string, body: object): Promise<any> {
    try { return await post(`/${{ campaign: 'campaigns', adset: 'ad_groups', ad: 'ads' }[level]}/${id}`, key, body); } catch (e) {
      if (!(e instanceof ProviderError) || e.kind !== 'temporary') throw e;
      throw new ProviderError('temporary', 'ChatGPT Ads did not confirm this change, so it may or may not have been saved. Wait a minute and open this again to see how it is now.');
    }
  },
};

const PAGE = 'OpenAI could not open the ad’s web page';
/** Why OpenAI rejected an ad. It answers with a code for web page problems and its own words for the rest. */
export function reviewNote(reason: unknown): string | null {
  const said = String(reason ?? '').trim();
  if (!said) return null;
  if (said === 'missing_favicon') return 'The website has no small icon (favicon). OpenAI needs one.';
  if (said === 'landing_page_image_processing_failed') return 'OpenAI could not read the pictures on the ad’s web page.';
  if (said === 'crawler_login_required') return `${PAGE}, because it asks for a sign-in.`;
  if (/^(robots_txt|crawler_bot_blocked|crawler_captcha)$/.test(said)) return `${PAGE}, because the website blocks OpenAI’s checker.`;
  const code = /^crawler_(\d{3})$/.exec(said)?.[1];
  if (code) return `${PAGE}. The website answered with error ${code}.`;
  if (/^(crawl_failed|unsupported_content_type|landing_page_unusable)$/.test(said)) return `${PAGE}.`;
  return said.slice(0, 1000);
}
