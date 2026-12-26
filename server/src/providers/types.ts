import type { Health } from '@puppy/shared';

export interface Tokens { accessToken: string; refreshToken?: string }
export interface Grant {
  tokens: Tokens; expiresAt: Date | null; externalUserId: string; login: string;
  /** What the person allowed, for networks that report it (Meta). */
  grantedScopes?: string[]; canPublish?: boolean;
}
export interface DiscoveredAccount {
  externalId: string; name: string; currency: string; timezone: string;
  health: Health; healthNote: string; managerId: string | null;
}
export interface DailyRow {
  campaignId: string; campaignName: string; campaignStatus: string; date: string;
  spendMicros: number; impressions: number; clicks: number; results: number;
}

export interface AdDailyRow {
  campaignId: string; campaignName: string; adsetId: string; adsetName: string; adsetStatus: string;
  adId: string; adName: string; adStatus: string; creativeId: string; date: string;
  spendMicros: number; impressions: number; clicks: number; results: number;
}
export type CreativeKind = 'image' | 'video' | 'text';
/** What an ad looks like. `imageUrl` is the network's own link, which can expire, so the picture is copied once. */
export interface CreativeInfo { creativeId: string; kind: CreativeKind; title: string; body: string; cta: string; imageUrl: string | null }
export interface AdsData { rows: AdDailyRow[]; creatives: CreativeInfo[] }

/** Deliberately has no method that writes. Creating or changing ads needs a separate, approved connector. */
export interface AdProvider {
  /** Sign-in networks (Meta, Google). */
  authUrl?(state: string): string;
  exchange?(code: string): Promise<Grant>;
  /** A second sign-in that also asks for permission to create ads. Only Meta has one. */
  publishAuthUrl?(state: string): string;
  /** Key networks (ChatGPT Ads): the advertiser pastes a read-only key for one ad account. */
  checkKey?(key: string): Promise<{ account: DiscoveredAccount; login: string }>;
  listAccounts(tokens: Tokens): Promise<{ accounts: DiscoveredAccount[]; warnings: string[] }>;
  fetchDaily(tokens: Tokens, account: { externalId: string; managerId?: string | null }, from: string, to: string): Promise<DailyRow[]>;
  /** Ad sets (Google: ad groups) and ads, day by day, with what each ad looks like. `have` lists creatives already saved, which need no new read. */
  /** A short-lived link to the network's own preview of one ad, which plays videos. Not every network has one. */
  previewAd?(tokens: Tokens, adId: string): Promise<{ url: string; width: number; height: number } | null>;
  fetchAds(tokens: Tokens, account: { externalId: string; managerId?: string | null }, from: string, to: string, have?: Set<string>): Promise<AdsData>;
}

export type ProblemKind = 'reconnect' | 'permission' | 'temporary' | 'rejected';

/** Message is safe to show: it never includes a URL, header or token. */
export class ProviderError extends Error {
  constructor(public kind: ProblemKind, message: string) { super(message); this.name = 'ProviderError'; }
}

export async function request(network: string, url: string, init: RequestInit = {}, timeoutMs = 60_000): Promise<{ status: number; body: any }> {
  let res: Response;
  let body: any;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    body = await res.json().catch(() => null);
  } catch {
    throw new ProviderError('temporary', `${network} could not be reached.`);
  }
  // Meta also answers 500 for permanent errors, so a structured error is left for the caller to read.
  if ((res.status >= 500 && !body?.error?.code) || (res.ok && body === null)) {
    throw new ProviderError('temporary', `${network} had a temporary problem (${res.status}).`);
  }
  return { status: res.status, body };
}
