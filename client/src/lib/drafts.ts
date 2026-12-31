import { networkName, type AdDraftDto, type ConnectionDto, type DraftStatus, type DraftTargetDto, type LiveNetwork } from '@puppy/shared';

export const DRAFT_STATUS: Record<DraftStatus, [label: string, tone: 'good' | 'warn' | 'bad' | 'quiet']> = {
  draft: ['Draft', 'quiet'], approved: ['Creating…', 'quiet'], publishing: ['Creating…', 'quiet'], published: ['Created, paused', 'good'],
  in_review: ['In review', 'quiet'], active: ['Running', 'good'], rejected: ['Rejected', 'bad'], failed: ['Not created', 'warn'],
};
export const statusOf = (t: DraftTargetDto) => (t.removed ? ['Removed there', 'quiet'] as const : DRAFT_STATUS[t.status]);
/** Short names, as people say them. */
export const shortName = (n: LiveNetwork) => ({ meta: 'Meta', google: 'Google', openai: 'ChatGPT' })[n] ?? networkName(n);

const busy = (t: DraftTargetDto) => t.status === 'approved' || t.status === 'publishing';
/** Not created on this platform yet. */
export const isOpen = (t: DraftTargetDto) => t.status === 'draft' || t.status === 'failed';
export const isBusy = (d: AdDraftDto) => d.targets.some(busy);
export const canEdit = (d: AdDraftDto) => !isBusy(d) && (!d.targets.length || d.targets.some(isOpen));
/** Only a draft that no platform has been asked to create can be deleted. */
export const canDelete = (d: AdDraftDto) => d.targets.every((t) => t.status === 'draft');

export interface PublishAccount { id: string; externalId: string; name: string; currency: string; timezone: string }
/** Ad accounts of the logins where ad creation is on. */
export const publishAccounts = (connections: ConnectionDto[], network: LiveNetwork): PublishAccount[] => connections
  .filter((c) => c.network === network && !c.isDemo && c.canPublish && c.status !== 'needs_reconnect').flatMap((c) => c.accounts);

/** Where the owner turns the ad on. Null for a platform without a link of its own yet. */
export const managerLink = (network: LiveNetwork, account: { externalId: string }, adId: string): { url: string; name: string } | null => (network === 'meta'
  ? { name: 'Ads Manager', url: `https://adsmanager.facebook.com/adsmanager/manage/ads?${new URLSearchParams({ act: account.externalId, selected_ad_ids: adId })}` }
  : network === 'openai' ? { name: 'ChatGPT Ads Manager', url: 'https://ads.openai.com' } : null);
