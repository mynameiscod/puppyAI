import { createHmac } from 'node:crypto';
import type { Health } from '@puppy/shared';
import { env, redirectUri } from '../env';
import { addDays } from '../services/dates';
import { ProviderError, request, type AdDailyRow, type AdProvider, type CreativeInfo, type DailyRow, type DiscoveredAccount } from './types';

const graph = () => `https://graph.facebook.com/${env.metaVersion}`;

const STATUS: Record<number, [Health, string]> = {
  1: ['active', 'Active'], 2: ['problem', 'Disabled by Meta'], 3: ['problem', 'Payment is overdue'],
  7: ['problem', 'Under risk review'], 8: ['problem', 'Payment is pending'], 9: ['problem', 'In payment grace period'],
  100: ['problem', 'Closing soon'], 101: ['problem', 'Closed'],
};

export function fail(status: number, body: any): never {
  const code = Number(body?.error?.code);
  if (code === 190 || code === 102) throw new ProviderError('reconnect', 'Meta access has expired or was removed. Reconnect to continue.');
  if ([1, 2, 4, 17, 32, 341, 613].includes(code) || (code >= 80000 && code <= 80014) || status === 429) {
    throw new ProviderError('temporary', 'Meta is busy or limiting requests right now.');
  }
  if (code === 10 || (code >= 200 && code <= 299)) {
    throw new ProviderError('permission', 'This Meta login does not have permission to read that ad account.');
  }
  throw new ProviderError('rejected', `Meta rejected the request (code ${Number.isFinite(code) ? code : status}).`);
}

const proofOf = (token: string) => createHmac('sha256', env.key('META_APP_SECRET')).update(token).digest('hex');

/** `refuse` turns Meta's error into a ProviderError. The publisher passes its own, to explain errors about creating ads. */
export async function get(path: string, params: Record<string, string>, token: string, refuse: typeof fail = fail): Promise<any> {
  const query = new URLSearchParams({ ...params, appsecret_proof: proofOf(token) });
  const { status, body } = await request('Meta', `${graph()}${path}?${query}`, { headers: { Authorization: `Bearer ${token}` } });
  if (status >= 400 || body?.error) refuse(status, body);
  return body;
}

/** Only for meta-publish.ts, meta-edit.ts and meta-control.ts. Never retried here: after a timeout Meta may already have created the thing. */
export async function post(path: string, form: FormData, token: string, refuse: typeof fail, timeoutMs?: number): Promise<any> {
  form.set('appsecret_proof', proofOf(token));
  const { status, body } = await request('Meta', `${graph()}${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }, timeoutMs);
  if (status >= 400 || body?.error) refuse(status, body);
  return body;
}

/** Follows cursors instead of `paging.next`, because that URL carries the access token. */
export async function getAll(path: string, params: Record<string, string>, token: string, refuse: typeof fail = fail): Promise<any[]> {
  const out: any[] = [];
  let after = '';
  for (let page = 0; page < 500; page++) {
    const body = await get(path, after ? { ...params, after } : params, token, refuse);
    out.push(...(body.data ?? []));
    const next = body.paging?.next ? body.paging?.cursors?.after : undefined;
    if (!next || next === after) return out;
    after = next;
  }
  // Stopping here silently would under-report spend.
  throw new ProviderError('rejected', 'Meta returned more data than one sync can read.');
}

/** Long daily ranges make Meta answer "reduce the amount of data", so read 30 days at a time. */
function months(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  for (let start = from; start <= to; start = addDays(start, 30)) out.push([start, addDays(start, 29) < to ? addDays(start, 29) : to]);
  return out;
}

// "lead" is Meta's own total. Adding the other lead rows would count people twice.
const CREATIVES_PER_SYNC = 150;
export const PREVIEW_HOSTS = ['business.facebook.com', 'www.facebook.com'];

/** Reads the address out of the iframe Meta answers a preview request with. */
export function previewFrame(body: any): { url: string; width: number; height: number } | null {
  const html = String(body.data?.[0]?.body ?? '');
  const src = /src="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, '&');
  if (!src) return null;
  const url = new URL(src);
  // Only Meta's own preview page is ever put in the frame.
  if (url.protocol !== 'https:' || !PREVIEW_HOSTS.includes(url.hostname)) return null;
  const size = (name: string) => Number(new RegExp(`${name}="(\\d+)"`).exec(html)?.[1]) || null;
  return { url: url.href, width: size('width') ?? 540, height: size('height') ?? 690 };
}

const leads = (r: any) => Number(r.actions?.find((a: any) => a.action_type === 'lead')?.value ?? 0);

async function tokenCall(params: Record<string, string>): Promise<{ access_token: string; expires_in?: number }> {
  const query = new URLSearchParams({ client_id: env.key('META_APP_ID'), client_secret: env.key('META_APP_SECRET'), ...params });
  const { status, body } = await request('Meta', `${graph()}/oauth/access_token?${query}`);
  if (status >= 400 || !body?.access_token) fail(status, body);
  return body;
}

const PUBLISH_SCOPES = ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'pages_manage_ads', 'business_management'];

export const meta: AdProvider = {
  authUrl: (state) => `https://www.facebook.com/${env.metaVersion}/dialog/oauth?${new URLSearchParams({
    client_id: env.key('META_APP_ID'), redirect_uri: redirectUri('meta'), state, response_type: 'code', scope: 'ads_read',
  })}`,

  // rerequest makes Meta ask again for anything the person declined before.
  publishAuthUrl: (state) => {
    // A Facebook Login for Business configuration carries its own list of permissions.
    const configId = env.key('META_PUBLISH_CONFIG_ID');
    return `https://www.facebook.com/${env.metaVersion}/dialog/oauth?${new URLSearchParams({
      client_id: env.key('META_APP_ID'), redirect_uri: redirectUri('meta'), state, response_type: 'code', auth_type: 'rerequest',
      ...(configId ? { config_id: configId } : { scope: PUBLISH_SCOPES.join(',') }),
    })}`;
  },

  async exchange(code) {
    const short = await tokenCall({ code, redirect_uri: redirectUri('meta') });
    const long = await tokenCall({ grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token });
    const [me, permissions] = await Promise.all([
      get('/me', { fields: 'id,name' }, long.access_token),
      get('/me/permissions', {}, long.access_token),
    ]);
    const grantedScopes: string[] = (permissions.data ?? []).filter((p: any) => p.status === 'granted').map((p: any) => String(p.permission));
    if (!grantedScopes.includes('ads_read')) {
      throw new ProviderError('permission', 'Permission to read ads was not granted.');
    }
    return {
      tokens: { accessToken: long.access_token },
      expiresAt: long.expires_in ? new Date(Date.now() + long.expires_in * 1000) : null,
      externalUserId: String(me.id), login: String(me.name ?? 'Meta user'),
      grantedScopes, canPublish: grantedScopes.includes('ads_management') && grantedScopes.includes('pages_show_list'),
    };
  },

  async listAccounts({ accessToken }) {
    const rows = await getAll('/me/adaccounts', { fields: 'account_id,name,currency,timezone_name,account_status', limit: '100' }, accessToken);
    const accounts = rows.map((r): DiscoveredAccount => {
      const [health, healthNote] = STATUS[Number(r.account_status)] ?? ['unknown', 'Status not reported'];
      return {
        externalId: String(r.account_id), name: r.name || `Account ${r.account_id}`, currency: r.currency,
        timezone: r.timezone_name || 'Asia/Kolkata', health, healthNote, managerId: null,
      };
    });
    return { accounts, warnings: [] };
  },

  async fetchDaily({ accessToken }, { externalId }, from, to) {
    const campaigns = await getAll(`/act_${externalId}/campaigns`, { fields: 'id,effective_status', limit: '200' }, accessToken);
    const status = new Map(campaigns.map((c) => [String(c.id), String(c.effective_status ?? '')]));
    const out: DailyRow[] = [];
    for (const [start, end] of months(from, to)) {
      const rows = await getAll(`/act_${externalId}/insights`, {
        level: 'campaign', time_increment: '1', limit: '200',
        time_range: JSON.stringify({ since: start, until: end }),
        fields: 'campaign_id,campaign_name,spend,impressions,clicks,actions',
      }, accessToken);
      for (const r of rows) {
        out.push({
          campaignId: String(r.campaign_id), campaignName: r.campaign_name ?? '', campaignStatus: status.get(String(r.campaign_id)) ?? '',
          date: r.date_start, spendMicros: Math.round(Number(r.spend ?? 0) * 1e6),
          impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0), results: leads(r),
        });
      }
    }
    return out;
  },

  async previewAd({ accessToken }, adId) {
    return previewFrame(await get(`/${adId}/previews`, { ad_format: 'MOBILE_FEED_STANDARD' }, accessToken));
  },

  async fetchAds({ accessToken }, { externalId }, from, to, have = new Set<string>()) {
    const [ads, adsets] = await Promise.all([
      getAll(`/act_${externalId}/ads`, { fields: 'id,effective_status,creative{id}', limit: '200' }, accessToken),
      getAll(`/act_${externalId}/adsets`, { fields: 'id,effective_status', limit: '200' }, accessToken),
    ]);
    const adInfo = new Map(ads.map((a) => [String(a.id), { status: String(a.effective_status ?? ''), creativeId: a.creative?.id ? String(a.creative.id) : '' }]));
    const adsetStatus = new Map(adsets.map((a) => [String(a.id), String(a.effective_status ?? '')]));
    const rows: AdDailyRow[] = [];
    for (const [start, end] of months(from, to)) {
      const found = await getAll(`/act_${externalId}/insights`, {
        level: 'ad', time_increment: '1', limit: '200',
        time_range: JSON.stringify({ since: start, until: end }),
        fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,actions',
      }, accessToken);
      for (const r of found) {
        if (!r.ad_id) continue;
        const ad = adInfo.get(String(r.ad_id));
        rows.push({
          campaignId: String(r.campaign_id), campaignName: r.campaign_name ?? '',
          adsetId: String(r.adset_id), adsetName: r.adset_name ?? '', adsetStatus: adsetStatus.get(String(r.adset_id)) ?? '',
          adId: String(r.ad_id), adName: r.ad_name ?? '', adStatus: ad?.status ?? '', creativeId: ad?.creativeId ?? '',
          date: r.date_start, spendMicros: Math.round(Number(r.spend ?? 0) * 1e6),
          impressions: Number(r.impressions ?? 0), clicks: Number(r.clicks ?? 0), results: leads(r),
        });
      }
    }
    // A creative never changes, so each is read once: only ads that ran, and only those without a saved picture.
    // Meta no longer accepts several ids in one request, so they go one at a time, a few at once, with a cap per sync.
    const ids = [...new Set(rows.map((r) => r.creativeId).filter((id) => id && !have.has(id)))].slice(0, CREATIVES_PER_SYNC);
    const creatives: CreativeInfo[] = [];
    let next = 0;
    let refused: ProviderError | undefined;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++]!;
        let c: any;
        try {
          c = await get(`/${id}`, { fields: 'id,object_type,title,body,call_to_action_type,thumbnail_url,image_url', thumbnail_width: '480', thumbnail_height: '480' }, accessToken);
        } catch (e) {
          // A picture from a Page this login cannot see should not hide the numbers.
          if (e instanceof ProviderError && (e.kind === 'permission' || e.kind === 'rejected')) { refused ??= e; continue; }
          throw e;
        }
        const image = c.thumbnail_url || c.image_url || null;
        creatives.push({
          creativeId: String(c.id ?? id), kind: c.object_type === 'VIDEO' ? 'video' : image ? 'image' : 'text',
          title: c.title ?? '', body: c.body ?? '', cta: c.call_to_action_type ?? '', imageUrl: image,
        });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    // One odd creative is skipped. Meta refusing every one means something changed, and that should be seen.
    if (refused && !creatives.length) throw refused;
    return { rows, creatives };
  },
};
