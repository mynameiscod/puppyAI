import type { LiveNetwork, Network } from './networks';

export type Role = 'owner' | 'viewer';
export interface SessionUser { id: string; name: string; email: string; role: Role; tenantName: string; emailConfirmed: boolean;
  /** False until the email service is set up, so nobody is told to look for an email that was never sent. */
  canEmail: boolean;
  /** Runs this Puppy installation. Not the same as owning a workspace. */
  platformAdmin: boolean }

export type SetupGroup = LiveNetwork | 'email';
export interface SetupDto {
  /** Secrets are never sent back: `true` only says that one is saved. */
  groups: Record<SetupGroup, { ready: boolean; saved: Record<string, string | true> }>;
  redirect: Record<LiveNetwork, string>;
  appUrl: string;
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
export interface DayPoint { date: string; meta: number | null; google: number | null }
export interface NetworkRow extends Totals {
  network: LiveNetwork; accounts: number;
  /** As counted by the network itself. Never added together across networks. */
  results: number; resultsLabel: string; costPerResult: number | null;
}
export interface CampaignRow {
  key: string; name: string; network: LiveNetwork; account: string; status: string;
  spend: number; clicks: number; ctr: number | null; results: number; costPerResult: number | null;
}
export interface AccountRow extends AccountDto { spend: number; previousSpend: number; impressionsLastDay: number | null }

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
  actions: ActionItem[];
  syncing: boolean; lastSyncedAt: string | null;
}

export interface ActivityDto { id: string; at: string; actor: string; text: string }
