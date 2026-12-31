import type { LiveNetwork } from '@puppy/shared';
import type { AccountDoc, AdDraftDoc } from '../../models';

/** Text that is safe to show to the owner. */
export class DraftError extends Error {}

/** One platform's part of an ad: its account, budget and what happened there. */
export type Target = NonNullable<NonNullable<AdDraftDoc['targets']>[LiveNetwork]>;
export interface Login { token: string; account: AccountDoc; act: string }
export type Frame = { url: string; width: number; height: number };
export type Wait = (ms: number) => Promise<void>;

export interface Job {
  d: AdDraftDoc; t: Target; login: Login;
  /** Makes one thing and saves its id at once, or returns the id an earlier try saved. */
  once(id: string, make: () => Promise<string>): Promise<string>;
  /** Saves the id of an uploaded picture or video, only while the ad still uses that file and account. */
  keepMedia(id: string, value: string): Promise<void>;
  wait: Wait;
}

/**
 * Everything Puppy asks of a platform it creates ads on. To add one: write this, list it in ./index.ts and in
 * PUBLISH_NETWORKS, and give the form its extra boxes. Ids are kept under names the platform chooses, except
 * `campaignId` (something exists there) and `adId` (the finished ad), which every platform uses.
 */
export interface AdPlatform {
  name: string;
  /** Where the owner turns the ad on. */
  manager: string;
  /** It has its own text and places on the draft, so the shared text and audience do not matter to it. The picture is always shared. */
  ownText?: boolean;
  /** What the ad still needs for this platform only. Asks nobody. */
  check(d: AdDraftDoc, t: Target): string[];
  /** In whole currency (rupees, not paise). */
  minimumDailyBudget(login: Login): Promise<number>;
  /** Sends only the picture or video, for a preview. Creates no ad. */
  prepareMedia(job: Omit<Job, 'once' | 'wait'>): Promise<void>;
  /** 'waiting' means the picture or video is not there yet; 'preparing' means the platform is working on it. */
  preview(d: AdDraftDoc, t: Target, login: Login): Promise<Frame | 'waiting' | 'preparing' | null>;
  /** Creates everything PAUSED, with no exceptions, each step through `once`. */
  publish(job: Job): Promise<void>;
  review(login: Login, adId: string): Promise<{ status: 'published' | 'in_review' | 'active' | 'rejected'; note: string | null } | 'removed'>;
  /** Ids of what a failed try already made that no longer fits after these fields changed. */
  outdated(changed: string[]): string[];
}
