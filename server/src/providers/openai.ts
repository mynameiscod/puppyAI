import type { Health } from '@puppy/shared';
import { ProviderError, request, type AdDailyRow, type AdProvider, type CreativeInfo, type DailyRow, type DiscoveredAccount } from './types';

/**
 * ChatGPT Ads, through OpenAI's Advertiser API. There is no sign-in for other tools: the advertiser creates an
 * API key in Ads Manager (one key per ad account) and pastes it into Puppy. This file only reads with it.
 */
const BASE = 'https://api.ads.openai.com/v1';
const NAME = 'ChatGPT Ads';

function fail(status: number, body: any): never {
  const code = String(body?.error?.code ?? body?.error?.type ?? status);
  if (status === 401) throw new ProviderError('reconnect', 'ChatGPT Ads did not accept the key. It may have been deleted. Add a new one on the Ad networks page.');
  if (status === 403) throw new ProviderError('permission', 'This ChatGPT Ads key cannot read that ad account.');
  if (status === 429 || status >= 500) throw new ProviderError('temporary', 'ChatGPT Ads is busy or limiting requests right now.');
  throw new ProviderError('rejected', `ChatGPT Ads rejected the request (${code}).`);
}

type Params = [string, string][];
export async function get(path: string, params: Params, key: string): Promise<any> {
  const query = new URLSearchParams(params).toString();
  const { status, body } = await request(NAME, `${BASE}${path}${query ? `?${query}` : ''}`, { headers: { Authorization: `Bearer ${key}` } });
  if (status >= 400) fail(status, body);
  return body;
}

/** Only for openai-control.ts and openai-publish.ts. OpenAI's own words are shown, without links, because they say what to fix. */
export async function post(path: string, key: string, send?: object | FormData, headers: Record<string, string> = {}): Promise<any> {
  const file = send instanceof FormData;
  const { status, body } = await request(NAME, `${BASE}${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, ...(send && !file && { 'Content-Type': 'application/json' }), ...headers },
    ...(send && { body: file ? send : JSON.stringify(send) }),
  }, file ? 180_000 : undefined);
  if (status < 400) return body;
  if (status === 403) throw new ProviderError('permission', 'ChatGPT Ads did not allow this change. The key in Puppy may be read-only. Create one that can manage ads, then use Replace key on the Ad networks page.');
  const said = status !== 401 && status !== 429 && status < 500 && typeof body?.error?.message === 'string'
    ? body.error.message.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().replace(/[.:]$/, '').slice(0, 300) : '';
  if (said) throw new ProviderError('rejected', `ChatGPT Ads did not accept this. ${said}.`);
  return fail(status, body);
}

/** Follows `last_id` while `has_more`. Stopping early would under-report spend, so too many pages is an error. */
export async function getAll(path: string, params: Params, key: string): Promise<any[]> {
  const out: any[] = [];
  let after = '';
  for (let page = 0; page < 200; page++) {
    const body = await get(path, after ? [...params, ['after', after]] : params, key);
    out.push(...(body?.data ?? []));
    if (!body?.has_more || !body.last_id || body.last_id === after) return out;
    after = String(body.last_id);
  }
  throw new ProviderError('rejected', 'ChatGPT Ads returned more data than one sync can read.');
}

const range = (from: string, to: string): Params => [['time_ranges[]', JSON.stringify({ type: 'date_range', since: from, until: to })]];
// Spend comes in whole currency units (12.50 = 12 rupees 50 paise); Puppy stores millionths.
const micros = (v: unknown) => Math.round(Number(v ?? 0) * 1e6);
const num = (v: unknown) => Number(v ?? 0) || 0;

/**
 * Daily insights at one level. `extra` fields are nice to have: conversions need conversion tracking switched on,
 * and a parent's id may not be offered at every level. When the API refuses the request, it is asked again
 * with one fewer extra field, until only the required ones are left.
 */
async function insights(key: string, level: 'campaign' | 'ad', fields: string[], extra: string[], from: string, to: string): Promise<any[]> {
  const base: Params = [['aggregation_level', level], ['time_granularity', 'daily'], ['limit', '2000'], ...range(from, to)];
  const ask = (f: string[]) => getAll('/ad_account/insights', [...base, ...f.map((x): [string, string] => ['fields[]', x])], key);
  for (let n = extra.length; ; n--) {
    try {
      return await ask([...fields, ...extra.slice(0, n)]);
    } catch (e) {
      if (!(e instanceof ProviderError && e.kind === 'rejected') || n === 0) throw e;
    }
  }
}

const day = (r: any): string => String(r.readable_time ?? '').slice(0, 10);

function healthOf(a: any): [Health, string] {
  const status = String(a.status ?? '').toLowerCase();
  const review = String(a.review?.status ?? '').toLowerCase();
  if (review === 'rejected') return ['problem', 'Rejected by OpenAI review'];
  if (review && review !== 'approved') return ['problem', 'Waiting for OpenAI review'];
  if (status === 'active' || !status) return ['active', 'Active'];
  return ['problem', `Account ${status}`];
}

export const openai: AdProvider = {
  async checkKey(key) {
    const a = await get('/ad_account', [], key);
    if (!a?.id) throw new ProviderError('rejected', 'ChatGPT Ads did not return an ad account for this key.');
    const [health, healthNote] = healthOf(a);
    const account: DiscoveredAccount = {
      externalId: String(a.id), name: String(a.name || `ChatGPT Ads ${a.id}`), currency: String(a.currency_code || 'USD'),
      timezone: String(a.timezone || 'UTC'), health, healthNote, managerId: null,
    };
    return { account, login: account.name };
  },

  async listAccounts({ accessToken }) {
    const { account } = await openai.checkKey!(accessToken);
    return { accounts: [account], warnings: [] };
  },

  async fetchDaily({ accessToken }, _account, from, to) {
    const [rows, campaigns] = await Promise.all([
      insights(accessToken, 'campaign', ['campaign_id', 'campaign_name', 'readable_time', 'spend', 'impressions', 'clicks'], ['conversions'], from, to),
      getAll('/campaigns', [['limit', '500']], accessToken),
    ]);
    const status = new Map(campaigns.map((c) => [String(c.id), String(c.status ?? '')]));
    return rows.filter((r) => r.campaign_id && day(r)).map((r): DailyRow => ({
      campaignId: String(r.campaign_id), campaignName: String(r.campaign_name ?? ''), campaignStatus: status.get(String(r.campaign_id)) ?? '',
      date: day(r), spendMicros: micros(r.spend), impressions: num(r.impressions), clicks: num(r.clicks), results: num(r.conversions),
    }));
  },

  async fetchAds({ accessToken }, _account, from, to) {
    // An ad does not name its ad group, nor an ad group its campaign, so the tree is read top down:
    // each campaign's ad groups, then each ad group's ads.
    const [rows, campaigns] = await Promise.all([
      insights(accessToken, 'ad', ['ad_id', 'ad_name', 'readable_time', 'spend', 'impressions', 'clicks'], ['campaign_id', 'conversions'], from, to),
      getAll('/campaigns', [['limit', '500']], accessToken),
    ]);
    const groupInfo = new Map<string, any>(), campaignOfGroup = new Map<string, any>();
    for (const c of campaigns) {
      for (const g of await getAll('/ad_groups', [['campaign_id', String(c.id)], ['limit', '500']], accessToken)) {
        if (!campaignOfGroup.has(String(g.id))) { campaignOfGroup.set(String(g.id), c); groupInfo.set(String(g.id), g); }
      }
    }
    const adOf = new Map<string, any>(), groupOf = new Map<string, string>();
    for (const gid of campaignOfGroup.keys()) {
      for (const a of await getAll('/ads', [['ad_group_id', gid], ['limit', '500']], accessToken)) {
        if (!adOf.has(String(a.id))) { adOf.set(String(a.id), a); groupOf.set(String(a.id), gid); }
      }
    }
    // The ad list may leave picture links empty; a single ad comes back with its links filled in.
    const pictureOf = (a: any) => a?.creative?.image_url || a?.creative?.images?.find((i: any) => i?.image_url)?.image_url || null;
    const shown = new Set(rows.map((r) => String(r.ad_id ?? '')));
    for (const [id, a] of adOf) {
      if (!shown.has(id) || pictureOf(a)) continue;
      try { adOf.set(id, await get(`/ads/${encodeURIComponent(id)}`, [], accessToken)); } catch { /* keep the words without a picture */ }
    }
    const campaignById = new Map(campaigns.map((c) => [String(c.id), c]));
    const creatives = new Map<string, CreativeInfo>();
    const out = rows.filter((r) => r.ad_id && day(r)).map((r): AdDailyRow => {
      const id = String(r.ad_id), ad = adOf.get(id) ?? {};
      const gid = groupOf.get(id) ?? '';
      const group = groupInfo.get(gid) ?? {};
      const campaign = campaignOfGroup.get(gid) ?? campaignById.get(String(r.campaign_id ?? '')) ?? {};
      const name = String(r.ad_name || ad.name || `Ad ${id}`);
      const creative = ad.creative ?? {};
      // The picture link is OpenAI's own and may expire; sync copies the picture once.
      const picture = pictureOf(ad);
      creatives.set(id, { creativeId: `ad-${id}`, kind: picture ? 'image' : 'text', title: String(creative.title ?? name), body: String(creative.body ?? ''), cta: '', imageUrl: picture ? String(picture) : null });
      return {
        campaignId: String(campaign.id ?? r.campaign_id ?? ''), campaignName: String(campaign.name ?? r.campaign_name ?? ''),
        adsetId: gid, adsetName: String(group.name ?? ''), adsetStatus: String(group.status ?? ''),
        adId: id, adName: name, adStatus: String(ad.status ?? ''), creativeId: `ad-${id}`,
        date: day(r), spendMicros: micros(r.spend), impressions: num(r.impressions), clicks: num(r.clicks), results: num(r.conversions),
      };
    });
    return { rows: out, creatives: [...creatives.values()] };
  },
};
