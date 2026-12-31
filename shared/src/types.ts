import type { AdWhere, AdWho } from './audience';
import type { LiveNetwork, Network } from './networks';

export type Role = 'owner' | 'viewer';
export interface SessionUser { id: string; name: string; email: string; role: Role; tenantName: string; emailConfirmed: boolean;
  /** False until the email service is set up, so nobody is told to look for an email that was never sent. */
  canEmail: boolean;
  /** Runs this Puppy installation. Not the same as owning a workspace. */
  platformAdmin: boolean;
  /** An owner who may create ads: any owner once it is open to customers, and only Puppy admins until then. */
  canCreateAds: boolean }

export type SetupGroup = 'meta' | 'google' | 'email' | 'research' | 'ai' | 'speech';
export interface SetupDto {
  /** Secrets are never sent back: `true` only says that one is saved. */
  groups: Record<SetupGroup, { ready: boolean; saved: Record<string, string | true> }>;
  redirect: Record<'meta' | 'google', string>;
  appUrl: string;
  /** Can every company owner create ads, and not only Puppy admins? */
  adCreationOpen: boolean;
}

export interface NetworkDto extends Network {
  /** Are the developer keys for this network present on the server? */
  configured: boolean;
  /** Only filled in during development. Customers never see setup details. */
  missingKeys: string[];
}

export type ConnectionStatus = 'choose_accounts' | 'connected' | 'needs_reconnect';
export interface ConnectionDto {
  id: string; network: LiveNetwork; status: ConnectionStatus; login: string; isDemo: boolean;
  /** Meta and ChatGPT Ads: the owner allowed Puppy to create ads with this login or key. For ChatGPT Ads also to edit them. */
  canPublish: boolean;
  /** ChatGPT Ads only: the owner lets Puppy pause and restart ads with this key. */
  canControl: boolean;
  tokenExpiresAt: string | null; connectedAt: string; accounts: AccountDto[];
}

export type Health = 'active' | 'problem' | 'unknown';
export type SyncState = 'queued' | 'syncing' | 'ok' | 'error';
export interface AccountDto {
  id: string; externalId: string; network: LiveNetwork; name: string; currency: string; timezone: string;
  health: Health; healthNote: string; syncState: SyncState; syncError: string | null; lastSyncedAt: string | null;
}

export interface AvailableAccount {
  externalId: string; name: string; currency: string; timezone: string;
  health: Health; healthNote: string; managerId: string | null; selected: boolean;
}
export interface AvailableAccountsDto { connectionId: string; network: LiveNetwork; accounts: AvailableAccount[]; warnings: string[] }

export interface Totals {
  spend: number; impressions: number; clicks: number;
  /** null when the denominator is zero: "not measurable" is different from 0. */
  ctr: number | null; cpc: number | null;
}
export interface DaySums { spend: number; impressions: number; clicks: number; results: number }
/** null when the network has not been read yet, which is different from a day without ads. */
export interface DayPoint { date: string; meta: DaySums | null; google: DaySums | null; openai: DaySums | null }
export interface NetworkRow extends Totals {
  network: LiveNetwork; accounts: number;
  /** As counted by the network itself. Never added together across networks. */
  results: number; resultsLabel: string; costPerResult: number | null;
  previousResults: number; previousCostPerResult: number | null;
}
export interface CampaignRow {
  key: string; name: string; network: LiveNetwork; account: string; status: string; running: boolean;
  spend: number; impressions: number; clicks: number; ctr: number | null; results: number; costPerResult: number | null;
}
export interface AccountRow extends AccountDto, Totals { previousSpend: number; impressionsLastDay: number | null; results: number; costPerResult: number | null }
/** Worked out from the numbers with fixed rules, not by an AI model. */
export interface Insight { id: string; tone: 'good' | 'watch' | 'info'; title: string; detail: string }

export type Evidence = 'fact' | 'check' | 'missing';
export interface ActionItem {
  id: string; severity: 'critical' | 'warning' | 'info'; evidence: Evidence;
  title: string; detail: string; link: string | null; linkLabel: string | null;
}

export interface DashboardDto {
  mode: 'empty' | 'demo' | 'live';
  range: { days: number; from: string; to: string; previousFrom: string; previousTo: string };
  currency: string; currencies: string[];
  totals: Totals; previous: Totals;
  series: DayPoint[]; networks: NetworkRow[]; accounts: AccountRow[]; campaigns: CampaignRow[];
  actions: ActionItem[]; insights: Insight[];
  /** Every account in this currency, for the filter. */
  choices: { id: string; name: string; network: LiveNetwork }[];
  /** Accounts the page is limited to. Empty means all. */
  selected: string[];
  syncing: boolean; lastSyncedAt: string | null;
}

/** Measured the same way as campaigns. `key` ties each row back to its campaign on the Overview. */
interface AdNumbers {
  spend: number; impressions: number; clicks: number; ctr: number | null; cpc: number | null;
  results: number; costPerResult: number | null;
}
export type AdKind = 'image' | 'video' | 'text';
export interface AdRow extends AdNumbers {
  key: string; network: LiveNetwork; account: string; campaignKey: string; campaign: string; adsetKey: string; adset: string;
  name: string; status: string; running: boolean;
  kind: AdKind | null; image: string | null; title: string; body: string; cta: string;
  /** The network can show its own preview of this ad, which plays videos. */
  canPreview: boolean;
  /** Its login or key allows changes. Whether this person may make them is a separate check. */
  canControl: boolean;
  /** The owner lets Puppy change its text, budget and so on. */
  canEdit: boolean;
}
export type ControlLevel = 'campaign' | 'adset' | 'ad';
export type ControlAction = 'pause' | 'restart';
/** What can be done from a network's status. Null when something above it decides, or the network rejected or closed it. */
export const controlFor = (status: string): ControlAction | null =>
  status.toUpperCase() === 'PAUSED' ? 'restart' : ['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES', 'PENDING_BILLING_INFO'].includes(status.toUpperCase()) ? 'pause' : null;
/** One campaign, ad set or ad, read from its network at this moment. */
export interface ControlDto {
  level: ControlLevel; key: string; name: string; account: string; currency: string;
  /** Its own switch. `status` is the network's word, which also takes in what is above it. */
  state: 'on' | 'paused' | 'closed'; status: string;
  dailyBudget: number | null; totalBudget: number | null; budgetOn: ControlLevel | null;
  /** Worth knowing before a restart. */
  warnings: string[];
  /** Why it can only be restarted at the network itself. */
  blocked: string | null;
}
/** A place on Meta: a city, or with `kind` a pincode or a whole state or country. Only a city has a radius, in kilometres. `country` (its code), `region` and `city` (Meta's keys of its state and city) tell what lies inside what. */
export interface EditCity { key: string; name: string; radius: number | null; kind?: 'region' | 'country' | 'zip'; country?: string; region?: string; city?: string }
/** The first place that lies inside another one of the list, with that other one. */
export function insideOf(list: EditCity[]): [inner: EditCity, outer: EditCity] | null {
  for (const x of list) {
    const outer = list.find((y) => (y.kind === 'country' && x.kind !== 'country' && x.country === y.key) || (y.kind === 'region' && (!x.kind || x.kind === 'zip') && x.region === y.key) || (!y.kind && x.kind === 'zip' && x.city === y.key));
    if (outer) return [x, outer];
  }
  return null;
}
export const insideText = ([inner, outer]: [EditCity, EditCity]) => `${inner.name} is already inside ${outer.name}. Remove one of them.`;
/** Where a place lies. `rings` are the outlines of its boundary as [latitude, longitude], empty when none is known. */
export interface MapAreaDto { lat: number; lon: number; rings: [number, number][][] }
export type EditGender = 'all' | 'men' | 'women';
/** One campaign, ad set (ad group) or ad at its network, as it is at this moment. What it does not have, or Puppy cannot change, is null. */
export interface EditDto {
  level: ControlLevel; key: string; network: LiveNetwork; account: string; currency: string; state: 'on' | 'paused' | 'closed';
  /** Sent back when saving, so a change someone else made in between is noticed. */
  rev: string;
  name: string;
  dailyBudget: number | null; totalBudget: number | null;
  /** Its last day can be changed. `endDate` null then means it has none. */
  ends: boolean; endDate: string | null;
  /** ChatGPT Ads. */
  places: PublishPlaceDto[] | null; hints: string[] | null;
  bid: { amount: number | null; kind: 'click' | 'conversion' | 'thousand'; fixed: boolean } | null;
  /** Meta. */
  audience: { cities: EditCity[] | null; ages: { min: number; max: number } | null; genders: EditGender | null; where: AdWhere; who: AdWho | null } | null;
  /** `fileId` is the network's id of the picture. `ctas` are the buttons to choose from. */
  card: { title: string; body: string; link: string | null; description: string | null; cta: string | null; ctas: string[]; fileId: string; canPicture: boolean; limits: { title: number; body: number } } | null;
  /** Why something is missing here, and where to change it. */
  note: string | null;
}
export type EditChanges = Partial<{
  name: string; dailyBudget: number; totalBudget: number; endDate: string | null; places: PublishPlaceDto[]; hints: string[]; bid: number;
  cities: EditCity[]; ages: { min: number; max: number }; genders: EditGender; where: AdWhere; who: AdWho; title: string; body: string; link: string; description: string; cta: string; fileId: string;
}>;
export interface AdsetRow extends AdNumbers {
  key: string; network: LiveNetwork; account: string; campaignKey: string; campaign: string;
  name: string; status: string; running: boolean; ads: number;
  /** Up to three pictures from its ads, most spend first. */
  images: string[];
  canControl: boolean; canEdit: boolean;
}
export interface AdsDto {
  mode: 'empty' | 'demo' | 'live';
  range: { days: number; from: string; to: string };
  currency: string; currencies: string[];
  choices: { id: string; name: string; network: LiveNetwork }[]; selected: string[];
  /** Meta says ad sets and leads, Google says ad groups and conversions. */
  networks: { network: LiveNetwork; groupLabel: string; resultsLabel: string; spend: number; results: number; costPerResult: number | null }[];
  adsets: AdsetRow[]; ads: AdRow[];
  campaigns: { key: string; name: string; status: string; canControl: boolean; canEdit: boolean }[];
  /** Networks where a real account could be paused from Puppy, but the owner has not turned that on. */
  readOnly: LiveNetwork[];
  /** Accounts whose ad details could not be read, with the reason. */
  problems: { account: string; message: string }[];
  syncing: boolean;
}

export type WatchKind = 'keyword' | 'meta_page' | 'google_advertiser';
export type MediaFilter = 'all' | 'video' | 'image';
/** Something Puppy looks for every day: a keyword, a competitor's Facebook page or a Google advertiser. */
export interface WatchDto {
  id: string; kind: WatchKind; value: string; label: string; mediaType: MediaFilter; languages: string[];
  lastRunAt: string | null; lastError: string | null; adsFound: number;
}
export interface FoundPage { id: string; name: string; detail: string; image: string | null }
export interface CompetitorAdDto {
  id: string; source: LiveNetwork; advertiser: string; advertiserId: string;
  format: 'video' | 'image' | 'carousel' | 'text';
  body: string; title: string; cta: string; link: string;
  startDate: string | null; endDate: string | null; active: boolean;
  /** From the first day it ran to its last day, or to today if it still runs. */
  daysRunning: number | null;
  /** How many versions the advertiser runs of this same ad (Meta groups them). */
  versions: number; platforms: string[];
  language: 'en' | 'te' | 'hi' | 'other'; cities: string[];
  video: string | null; image: string | null;
  /** The network's own page for the ad, for when no copy could be kept. */
  sourceLink: string | null;
  watches: string[]; firstSeenAt: string; lastSeenAt: string;
}
export interface CompetitorsDto {
  ready: boolean; canRun: boolean; running: boolean;
  /** Ads whose picture or video is still being copied. */
  saving: number;
  watches: WatchDto[]; ads: CompetitorAdDto[];
}

export interface ActivityDto { id: string; at: string; actor: string; text: string }

export type IdeaFormat = 'image' | 'carousel' | 'video';
export type IdeaLanguage = 'en' | 'te' | 'hi' | 'mixed';
/** Meta's own names for the button, so an approved idea can be published as it is. */
export const IDEA_CTAS = ['APPLY_NOW', 'LEARN_MORE', 'SIGN_UP', 'CONTACT_US', 'WHATSAPP_MESSAGE', 'CALL_NOW'] as const;
export type IdeaCta = (typeof IDEA_CTAS)[number];
export const CTA_LABEL: Record<IdeaCta, string> = {
  APPLY_NOW: 'Apply now', LEARN_MORE: 'Learn more', SIGN_UP: 'Sign up', CONTACT_US: 'Contact us', WHATSAPP_MESSAGE: 'Send WhatsApp message', CALL_NOW: 'Call now',
};
/** One picture, one carousel card, or one moment of a video. Pictures and cards have no seconds and no voice. */
export interface IdeaScene { seconds: number; shows: string; onScreen: string; voiceover: string }
export type IdeaStatus = 'new' | 'approved' | 'rejected';
export interface AdIdea {
  name: string; why: string; format: IdeaFormat; language: IdeaLanguage;
  primaryText: string; headline: string; description: string; cta: IdeaCta;
  scenes: IdeaScene[];
  /** What the owner must check or fill in before publishing. Empty when nothing. */
  careful: string;
  status: IdeaStatus;
}
export type AdGoal = 'leads' | 'traffic';
/** Buttons Meta accepts for each goal. WhatsApp and call ads need their own kind of ad set, which Puppy does not make yet. */
export const PUBLISH_CTAS: Record<AdGoal, IdeaCta[]> = {
  leads: ['APPLY_NOW', 'LEARN_MORE', 'SIGN_UP'],
  traffic: ['APPLY_NOW', 'LEARN_MORE', 'SIGN_UP', 'CONTACT_US'],
};
export const DRAFT_LIMITS = { name: 100, primaryText: 2000, headline: 80, description: 80 } as const;
/** A ChatGPT ad is a small card, so its text is much shorter. `hint` is one topic. */
export const CHATGPT_LIMITS = { title: 50, body: 100, hints: 50, hint: 200, places: 100 } as const;
/** In megabytes. */
export const MEDIA_LIMITS = { image: 30, video: 200 } as const;
/** A Facebook Page ads can come from. Its token never leaves the server. */
export interface PublishPageDto { id: string; name: string }
/** A place ChatGPT ads can show in, with OpenAI's id for it. */
export interface PublishPlaceDto { id: string; name: string }
/** A conversion that is set up in ChatGPT Ads Manager. */
export interface PublishGoalDto { id: string; name: string }
export interface PublishFormDto { id: string; name: string }
/** A city, state, country or pincode at Meta. `city` and `cityKey` are the main city of a pincode. */
export interface PublishCityDto { key: string; name: string; region: string; country: string; kind: 'city' | 'region' | 'country' | 'zip'; countryCode: string; regionKey: string; city: string; cityKey: string }
/** Most pincodes that can be added in one go. */
export const MAX_PINCODES = 100;
/** The codes in a pasted list, or none when it is anything else. */
export function pincodesIn(text: string): string[] {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  return parts.every((p) => /^\d{4,10}$/.test(p)) ? [...new Set(parts)] : [];
}
/** `key` is Meta's own number for the language. */
export interface PublishLanguageDto { key: number; name: string }
export type DraftStatus = 'draft' | 'approved' | 'publishing' | 'published' | 'in_review' | 'active' | 'rejected' | 'failed';
/** Platforms Puppy can create ads on today. The others are shown as coming soon. */
export const PUBLISH_NETWORKS: readonly LiveNetwork[] = ['meta', 'openai'];
/** One platform's part of an ad: its account and budget, and what happened there. */
export interface DraftTargetDto {
  network: LiveNetwork; status: DraftStatus; accountId: string | null;
  /** Whole units of the ad account's currency. */
  dailyBudget: number;
  /** Meta only. */
  pageId: string; pageName: string; leadFormId: string;
  /** ChatGPT Ads only: its own short text, address and places. `goalId` is a conversion to aim for, or empty for clicks. `bid` 0 leaves it to OpenAI. */
  title: string; body: string; link: string; places: PublishPlaceDto[]; hints: string[]; goalId: string; goalName: string; bid: number;
  /** Something for this ad already exists there, so the platform cannot be taken off the ad. */
  started: boolean;
  /** The platform's id of the ad, once it exists. */
  adId: string | null;
  campaignId: string | null; adsetId: string | null;
  /** The ad was deleted or archived there. */
  removed: boolean;
  error: string | null; reviewNote: string | null; publishedAt: string | null;
}
/** An ad filled in once, for one or more platforms. */
export interface AdDraftDto {
  id: string; name: string; targets: DraftTargetDto[]; ideaSetId: string | null; ideaIndex: number | null;
  objective: AdGoal; link: string; startDate: string; endDate: string | null;
  targeting: {
    /** Cities, states and countries. */
    cities: EditCity[];
    ageMin: number; ageMax: number; genders: 'all' | 'men' | 'women'; languages: PublishLanguageDto[]; advantageAudience: boolean; where: AdWhere; who: AdWho;
  };
  creative: { format: 'image' | 'video'; primaryText: string; headline: string; description: string; cta: IdeaCta; hasMedia: boolean };
  createdBy: string; createdAt: string; approvedBy: string | null; approvedAt: string | null;
}
export interface IdeaBrief { product: string; offer: string; city: string; language: IdeaLanguage; notes: string }
export interface IdeaSetDto {
  id: string; brief: IdeaBrief; state: 'writing' | 'done' | 'failed'; error: string | null; ideas: AdIdea[];
  /** What Claude was given: winning competitor ads and the owner's own ads with leads. */
  basis: { competitorAds: number; winners: number; ownAds: number };
  /** In US dollars, from the tokens Anthropic counted. */
  cost: number | null;
  createdBy: string; createdAt: string;
}
export interface IdeasDto {
  ready: boolean; left: number; perDay: number;
  /** Left out while the page polls for a set being written. */
  basis: { competitorAds: number; winners: number; ownAds: number } | null;
  sets: IdeaSetDto[];
}
