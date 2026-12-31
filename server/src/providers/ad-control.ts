import type { ControlLevel } from '@puppy/shared';

/** One campaign, ad set (ad group) or ad as the network has it now. Budgets are in the unit the network counts in. */
export interface ControlObject {
  name: string;
  /** The network's id of the ad account it is in. Null when the key itself only opens one ad account. */
  account: string | null;
  /** Its own switch: ACTIVE, PAUSED, or anything else when closed. `effective` also takes in what is above it, and review. */
  own: string; effective: string;
  dailyBudget: number; totalBudget: number; endsAt: Date | null;
  /** Nearest first: an ad's ad set, then its campaign. */
  above: { level: ControlLevel; name: string; own: string; dailyBudget: number; totalBudget: number; endsAt: Date | null }[];
  /** Other reasons the network gives for it not running, in plain words. */
  issues?: string[];
  /** Why Puppy must not restart it, when only the network's own site can. */
  blocked?: string;
}
export interface ChildStatus { id: string; own: string; effective: string; dailyBudget: number; totalBudget: number; endsAt: Date | null }
/** What it sits in, for networks that do not say so themselves. */
export interface Parents { adsetId: string; campaignId: string }

/** The only way Puppy starts or stops spending at a network. Every call follows an owner's click on one named thing. */
export interface AdControl {
  name: string;
  /** What the network calls an ad set. */
  group: 'ad set' | 'ad group';
  /** Where the owner can change everything else. */
  manager: string;
  /** How many of the network's units make one rupee, dollar and so on. */
  unit(currency: string): number;
  /** True when the network's statuses of things inside change with it. If not, only its own switch is saved. */
  cascades: boolean;
  read(token: string, level: ControlLevel, id: string, parents: Parents): Promise<ControlObject>;
  children(token: string, id: string, edge: 'adsets' | 'ads'): Promise<ChildStatus[]>;
  setStatus(token: string, level: ControlLevel, id: string, status: 'ACTIVE' | 'PAUSED'): Promise<void>;
}
