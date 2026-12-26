import type { AdDraftDto, ConnectionDto, DraftStatus } from '@puppy/shared';

export const DRAFT_STATUS: Record<DraftStatus, [label: string, tone: 'good' | 'warn' | 'bad' | 'quiet']> = {
  draft: ['Draft', 'quiet'], approved: ['Creating…', 'quiet'], publishing: ['Creating…', 'quiet'], published: ['Created, paused', 'good'],
  in_review: ['In review at Meta', 'quiet'], active: ['Running', 'good'], rejected: ['Rejected by Meta', 'bad'], failed: ['Not created', 'warn'],
};
export const isBusy = (d: AdDraftDto) => d.status === 'approved' || d.status === 'publishing';
export const canEdit = (d: AdDraftDto) => d.status === 'draft' || d.status === 'failed';

export interface PublishAccount { id: string; externalId: string; name: string; currency: string; timezone: string }
/** Ad accounts of the logins where ad creation is on. */
export const publishAccounts = (connections: ConnectionDto[]): PublishAccount[] => connections
  .filter((c) => c.network === 'meta' && !c.isDemo && c.canPublish && c.status !== 'needs_reconnect').flatMap((c) => c.accounts);

export const adsManagerLink = (account: { externalId: string }, adId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/ads?${new URLSearchParams({ act: account.externalId, selected_ad_ids: adId })}`;
