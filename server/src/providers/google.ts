import type { Health } from '@puppy/shared';
import { env, redirectUri } from '../env';
import { ProviderError, request, type AdProvider, type CreativeInfo, type DiscoveredAccount } from './types';

const SCOPE = 'https://www.googleapis.com/auth/adwords';
const api = () => `https://googleads.googleapis.com/${env.googleVersion}`;

const STATUS: Record<string, [Health, string]> = {
  ENABLED: ['active', 'Active'], SUSPENDED: ['problem', 'Suspended by Google'],
  CANCELED: ['problem', 'Cancelled'], CLOSED: ['problem', 'Closed'],
};

function fail(status: number, raw: any): never {
  const error = (Array.isArray(raw) ? raw[0] : raw)?.error;
  const codes: string[] = (error?.details ?? []).flatMap((d: any) => d.errors ?? []).flatMap((e: any) => Object.values(e.errorCode ?? {}));
  const has = (...names: string[]) => names.some((n) => codes.includes(n));
  if (has('DEVELOPER_TOKEN_NOT_APPROVED')) {
    throw new ProviderError('permission', 'The Google Ads developer token only has test access. Apply for Basic access in the API Center.');
  }
  if (has('DEVELOPER_TOKEN_INVALID', 'DEVELOPER_TOKEN_PROHIBITED')) {
    throw new ProviderError('permission', 'Google did not accept the developer token for this Google Cloud project.');
  }
  if (has('CUSTOMER_NOT_ENABLED')) throw new ProviderError('permission', 'This Google Ads account is not enabled.');
  if (has('NOT_ADS_USER')) throw new ProviderError('permission', 'This Google login has no Google Ads account.');
  if (status === 401) throw new ProviderError('reconnect', 'Google access has expired or was removed. Reconnect to continue.');
  if (status === 403) throw new ProviderError('permission', 'This Google login does not have permission to read that ad account.');
  if (status === 429 || status >= 500) throw new ProviderError('temporary', 'Google is busy or limiting requests right now.');
  throw new ProviderError('rejected', `Google rejected the request (${codes[0] ?? status}).`);
}

async function token(params: Record<string, string>): Promise<any> {
  const { status, body } = await request('Google', 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.key('GOOGLE_CLIENT_ID'), client_secret: env.key('GOOGLE_CLIENT_SECRET'), ...params }),
  });
  if (body?.error === 'invalid_grant') throw new ProviderError('reconnect', 'Google access has expired or was removed. Reconnect to continue.');
  if (status >= 400 || !body?.access_token) throw new ProviderError('rejected', `Google sign-in failed (${body?.error ?? status}).`);
  return body;
}

const access = async (refreshToken?: string) => {
  if (!refreshToken) throw new ProviderError('reconnect', 'Google access is missing. Reconnect to continue.');
  return (await token({ grant_type: 'refresh_token', refresh_token: refreshToken })).access_token as string;
};

const headers = (accessToken: string, loginCustomerId?: string | null) => ({
  Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json',
  'developer-token': env.key('GOOGLE_ADS_DEVELOPER_TOKEN'),
  ...(loginCustomerId ? { 'login-customer-id': loginCustomerId } : {}),
});

async function search(accessToken: string, customerId: string, loginCustomerId: string | null | undefined, query: string): Promise<any[]> {
  const { status, body } = await request('Google', `${api()}/customers/${customerId}/googleAds:searchStream`, {
    method: 'POST', headers: headers(accessToken, loginCustomerId), body: JSON.stringify({ query }),
  });
  if (status >= 400) fail(status, body);
  return (body as any[]).flatMap((chunk) => chunk.results ?? []);
}

export const google: AdProvider = {
  authUrl: (state) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.key('GOOGLE_CLIENT_ID'), redirect_uri: redirectUri('google'), state, response_type: 'code',
    scope: `openid email ${SCOPE}`, access_type: 'offline', prompt: 'consent select_account',
  })}`,

  async exchange(code) {
    const body = await token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri('google') });
    if (!String(body.scope ?? '').split(' ').includes(SCOPE)) throw new ProviderError('permission', 'Permission to read Google Ads was not granted.');
    if (!body.refresh_token || !body.id_token) throw new ProviderError('rejected', 'Google did not return lasting access.');
    // Received straight from Google over TLS in this same call, so the signature needs no separate check.
    const claims = JSON.parse(Buffer.from(String(body.id_token).split('.')[1] ?? '', 'base64url').toString('utf8'));
    return {
      tokens: { accessToken: '', refreshToken: body.refresh_token }, expiresAt: null,
      externalUserId: String(claims.sub), login: String(claims.email ?? 'Google user'),
    };
  },

  async listAccounts({ refreshToken }) {
    const accessToken = await access(refreshToken);
    const { status, body } = await request('Google', `${api()}/customers:listAccessibleCustomers`, { headers: headers(accessToken) });
    if (status >= 400) fail(status, body);
    const found = new Map<string, DiscoveredAccount>();
    const warnings: string[] = [];
    const problems: ProviderError[] = [];
    const roots: string[] = (body.resourceNames ?? []).map((n: string) => n.split('/')[1]!);
    for (const root of roots) {
      try {
        // Returns the account itself and, for a manager account, every client under it.
        const rows = await search(accessToken, root, root,
          'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.status FROM customer_client');
        for (const { customerClient: c } of rows) {
          const id = String(c.id);
          if (c.manager || found.has(id)) continue;
          const [health, healthNote] = STATUS[c.status] ?? ['unknown', 'Status not reported'];
          found.set(id, {
            externalId: id, name: c.descriptiveName || `Account ${id}`, currency: c.currencyCode ?? 'INR',
            timezone: c.timeZone ?? 'Asia/Kolkata', health: health as Health, healthNote, managerId: root,
          });
        }
      } catch (e) {
        if (!(e instanceof ProviderError) || e.kind === 'reconnect') throw e;
        problems.push(e);
        warnings.push(`Account ${root}: ${e.message}`);
      }
    }
    // When every account fails, report why instead of showing an empty list.
    if (!found.size && problems[0]) throw problems[0];
    return { accounts: [...found.values()], warnings };
  },

  async fetchDaily({ refreshToken }, { externalId, managerId }, from, to) {
    const rows = await search(await access(refreshToken), externalId, managerId,
      `SELECT campaign.id, campaign.name, campaign.status, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE segments.date BETWEEN '${from}' AND '${to}'`);
    return rows.map((r) => ({
      campaignId: String(r.campaign.id), campaignName: r.campaign.name ?? '', campaignStatus: r.campaign.status ?? '',
      date: r.segments.date, spendMicros: Number(r.metrics?.costMicros ?? 0),
      impressions: Number(r.metrics?.impressions ?? 0), clicks: Number(r.metrics?.clicks ?? 0),
      results: Number(r.metrics?.conversions ?? 0),
    }));
  },

  async fetchAds({ refreshToken }, { externalId, managerId }, from, to) {
    const found = await search(await access(refreshToken), externalId, managerId,
      `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group.status, ad_group_ad.status, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM ad_group_ad WHERE segments.date BETWEEN '${from}' AND '${to}'`);
    const creatives = new Map<string, CreativeInfo>();
    const rows = found.map((r) => {
      const ad = r.adGroupAd?.ad ?? {};
      const id = String(ad.id);
      const headlines: string[] = (ad.responsiveSearchAd?.headlines ?? []).map((h: any) => String(h.text ?? '')).filter(Boolean);
      const lines: string[] = (ad.responsiveSearchAd?.descriptions ?? []).map((h: any) => String(h.text ?? '')).filter(Boolean);
      // Search ads have no picture: the words are the ad.
      creatives.set(id, { creativeId: `ad-${id}`, kind: 'text', title: headlines.slice(0, 3).join(' | '), body: lines[0] ?? '', cta: '', imageUrl: null });
      return {
        campaignId: String(r.campaign.id), campaignName: r.campaign.name ?? '',
        adsetId: String(r.adGroup?.id), adsetName: r.adGroup?.name ?? '', adsetStatus: r.adGroup?.status ?? '',
        adId: id, adName: ad.name || headlines[0] || `Ad ${id}`, adStatus: r.adGroupAd?.status ?? '', creativeId: `ad-${id}`,
        date: r.segments.date, spendMicros: Number(r.metrics?.costMicros ?? 0),
        impressions: Number(r.metrics?.impressions ?? 0), clicks: Number(r.metrics?.clicks ?? 0),
        results: Number(r.metrics?.conversions ?? 0),
      };
    });
    return { rows, creatives: [...creatives.values()] };
  },
};
