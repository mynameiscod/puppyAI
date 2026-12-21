/** Performance: the daily brief, alerts, the budget ceiling and the client's CRM. Built for any client, not one business. */

export type CrmProvider = 'custom_api' | 'csv' | 'leadsquared' | 'zoho' | 'hubspot' | 'salesforce' | 'meritto' | 'freshsales' | 'pipedrive';
export interface CrmChoice { id: CrmProvider; name: string; ready: boolean; about: string }
/** The ones marked ready can be set up today. The others are listed so clients see what is coming. */
export const CRM_CHOICES: CrmChoice[] = [
  { id: 'custom_api', name: 'Your own or custom CRM', ready: true, about: 'Any CRM with a web address that returns leads as JSON. Map its fields once.' },
  { id: 'csv', name: 'Upload a CSV file', ready: true, about: 'Export leads from any CRM or spreadsheet and upload them. Only the mapped columns leave your computer.' },
  { id: 'leadsquared', name: 'LeadSquared', ready: false, about: 'Common with education and sales teams in India.' },
  { id: 'zoho', name: 'Zoho CRM', ready: false, about: 'Zoho\'s CRM.' },
  { id: 'hubspot', name: 'HubSpot', ready: false, about: 'HubSpot CRM.' },
  { id: 'salesforce', name: 'Salesforce', ready: false, about: 'Salesforce Sales Cloud.' },
  { id: 'meritto', name: 'Meritto (NoPaperForms)', ready: false, about: 'Admissions CRM for colleges and institutes.' },
  { id: 'freshsales', name: 'Freshsales', ready: false, about: 'Freshworks CRM.' },
  { id: 'pipedrive', name: 'Pipedrive', ready: false, about: 'Pipedrive CRM.' },
];

/** Every client's stage names are mapped onto these, so one brief works for every business. */
export type FunnelStep = 'new' | 'contacted' | 'qualified' | 'won' | 'lost';
export const FUNNEL_STEPS: { id: FunnelStep; label: string; hint: string }[] = [
  { id: 'new', label: 'New', hint: 'Not reached yet' },
  { id: 'contacted', label: 'Contacted', hint: 'Called or messaged' },
  { id: 'qualified', label: 'Qualified', hint: 'Serious: demo, visit or meeting' },
  { id: 'won', label: 'Won', hint: 'Paid: admission or sale' },
  { id: 'lost', label: 'Lost', hint: 'Not interested or junk' },
];
/** A first guess from the stage's name. The owner checks and changes it. */
export function guessStep(stage: string): FunnelStep {
  const s = stage.toLowerCase();
  if (/lost|dead|junk|invalid|not interested|spam|duplicate|wrong|reject|disqualif/.test(s)) return 'lost';
  if (/admi|enrol|won|paid|seat|joined|converted|customer|booked|sale|purchase|closed/.test(s)) return 'won';
  if (/demo|visit|qualif|interest|nurtur|counsel|meeting|trial|hot|warm/.test(s)) return 'qualified';
  if (/contact|connect|call|follow|reach|attempt|talk/.test(s)) return 'contacted';
  return 'new';
}

/** Fields Puppy reads from each lead. No names, phone numbers or emails are ever read or kept. */
export const CRM_FIELDS = [
  { id: 'id', label: 'Lead ID', need: true, hint: 'Unique for each lead' },
  { id: 'created', label: 'Created date', need: true, hint: 'When the lead came in' },
  { id: 'campaign', label: 'Campaign name', need: false, hint: 'The ad campaign name, or the source like "website"' },
  { id: 'campaignId', label: 'Campaign ID', need: false, hint: 'The ad network\'s campaign ID, if your CRM keeps it' },
  { id: 'adId', label: 'Ad ID', need: false, hint: 'The ad network\'s ad ID, if your CRM keeps it' },
  { id: 'stage', label: 'Stage', need: true, hint: 'Where the lead is now, like "Demo" or "Admitted"' },
] as const;
export type CrmField = (typeof CRM_FIELDS)[number]['id'];
export type CrmMapping = Record<CrmField, string>;
/** One lead as Puppy keeps it. */
export interface CrmRow { id: string; created: string; campaign: string; campaignId: string; adId: string; stage: string }

export interface CrmDto {
  provider: CrmProvider | null;
  url: string; authHeader: string; tokenSaved: boolean; recordsPath: string;
  mapping: CrmMapping;
  /** Stage names found in the client's leads, with how many leads are in each, and the step each counts as. */
  stages: { name: string; leads: number; step: FunnelStep }[];
  leads: number;
  /** Leads whose campaign matches a campaign in the connected ad accounts. */
  matched: number;
  lastSyncAt: string | null; lastError: string | null; syncing: boolean;
}
/** What the test of a CRM address found, for mapping its fields. Values are cut short. */
export interface CrmTestDto { count: number; fields: { name: string; example: string }[] }

export type AlertKind = 'spend_stopped' | 'cpl_spike' | 'ad_rejected' | 'account_problem' | 'budget';
export const ALERT_KINDS: { id: AlertKind; label: string; hint: string }[] = [
  { id: 'spend_stopped', label: 'Spend stopped', hint: 'An account that was spending spent nothing yesterday' },
  { id: 'cpl_spike', label: 'Cost per lead jumped', hint: 'A campaign\'s cost per lead yesterday is far above its normal' },
  { id: 'ad_rejected', label: 'Ad rejected', hint: 'The ad network rejected an ad' },
  { id: 'account_problem', label: 'Account problem', hint: 'An account is disabled, has a payment problem or lost access' },
  { id: 'budget', label: 'Monthly budget', hint: 'Spend is on track to pass the monthly ceiling' },
];
export interface PerformanceSettings {
  /** The most the client wants to spend in a calendar month, in the main currency. Null means no ceiling. */
  monthlyBudget: number | null;
  alerts: Record<AlertKind, boolean>;
  /** A campaign's cost per lead counts as jumped when it is this many percent above its 14-day level. */
  spikePercent: number;
  /** Below this spend in a day, a campaign is too small to judge. */
  minSpend: number;
  channels: { email: boolean; emails: string[]; whatsapp: boolean };
}
export const DEFAULT_PERFORMANCE: PerformanceSettings = {
  monthlyBudget: null,
  alerts: { spend_stopped: true, cpl_spike: true, ad_rejected: true, account_problem: true, budget: true },
  spikePercent: 50, minSpend: 500,
  channels: { email: false, emails: [], whatsapp: false },
};

export interface AlertDto { id: string; kind: AlertKind; urgent: boolean; title: string; detail: string; day: string; at: string; dismissed: boolean }

export interface BriefCampaign {
  key: string; name: string; network: 'meta' | 'google'; running: boolean;
  spend: number; leads: number; costPerLead: number | null;
  /** From the CRM, matched by campaign. Null when no CRM is connected. */
  crm: { leads: number; qualified: number; won: number; lost: number; costPerQualified: number | null; costPerWon: number | null } | null;
}
export interface BriefTotals { spend: number; leads: number; costPerLead: number | null }
export interface BriefDto {
  currency: string; day: string;
  yesterday: BriefTotals; last7: BriefTotals; previous7: BriefTotals;
  month: { label: string; spend: number; projected: number; budget: number | null; daysLeft: number };
  /** The last 30 days, most spend first. */
  campaigns: BriefCampaign[];
  /** CRM totals for leads from ads in the last 30 days. */
  crm: { leads: number; qualified: number; won: number; costPerQualified: number | null; costPerWon: number | null; unmatched: number } | null;
  notes: string[];
}
export interface PerformanceDto {
  mode: 'empty' | 'demo' | 'live';
  brief: BriefDto | null; alerts: AlertDto[];
  settings: PerformanceSettings;
  crm: { provider: CrmProvider | null; leads: number; lastSyncAt: string | null; lastError: string | null };
  emailReady: boolean;
}
