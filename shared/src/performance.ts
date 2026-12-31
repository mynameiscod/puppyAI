import type { LiveNetwork } from './networks';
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

/** Every client's stage names are mapped onto these, so one brief works for every business. In order, except lost. */
export type FunnelStep = 'new' | 'contacted' | 'connected' | 'qualified' | 'demo_booked' | 'demo_attended' | 'reserved' | 'won' | 'lost';
export const FUNNEL_STEPS: { id: FunnelStep; label: string; hint: string }[] = [
  { id: 'new', label: 'New', hint: 'Not reached yet' },
  { id: 'contacted', label: 'Contacted', hint: 'Called or messaged, not reached yet' },
  { id: 'connected', label: 'Spoke to them', hint: 'Someone talked with the person' },
  { id: 'qualified', label: 'Qualified', hint: 'Serious: fits the course, interested, talked fees' },
  { id: 'demo_booked', label: 'Demo booked', hint: 'A demo, visit or session is booked' },
  { id: 'demo_attended', label: 'Demo attended', hint: 'Came to the demo, visit or session' },
  { id: 'reserved', label: 'Seat reserved', hint: 'Reserved a seat, not fully paid' },
  { id: 'won', label: 'Won', hint: 'Paid: admission or sale' },
  { id: 'lost', label: 'Lost', hint: 'Not interested or junk' },
];
const RANK: Record<FunnelStep, number> = { new: 0, contacted: 1, connected: 2, qualified: 3, demo_booked: 4, demo_attended: 5, reserved: 6, won: 7, lost: -1 };
/**
 * Whether a lead now at `step` got at least as far as `target`. A CRM shows only where a lead is now,
 * so a lost lead counts only as a lead: how far it got before it was lost is not known.
 */
export const reached = (step: FunnelStep, target: FunnelStep) => step !== 'lost' && RANK[step] >= RANK[target];
/** A first guess from the stage's name. The owner checks and changes it. */
export function guessStep(stage: string): FunnelStep {
  const s = stage.toLowerCase();
  // Cannot or will not join: not eligible, fake, test or wrong numbers.
  if (/lost|dead|junk|invalid|not interested|spam|duplicate|wrong|reject|disqualif|not eligible|non[- ]?eligible|ineligible|fake|test lead|not relevant|no requirement|not required|dropped/.test(s)) return 'lost';
  if (/seat|reserv|token|advance|block/.test(s)) return 'reserved';
  if (/admi|enrol|won|paid|joined|converted|customer|sale|purchase|closed/.test(s)) return 'won';
  if (/(demo|trial|visit|session|webinar).*(done|attend|complet|visited)|attended/.test(s)) return 'demo_attended';
  if (/demo|trial|visit|session|webinar/.test(s)) return 'demo_booked';
  if (/qualif|interest|nurtur|counsel|meeting|hot|warm/.test(s)) return 'qualified';
  // Someone picked up and talked. "Not connected" and "not picked" are only attempts.
  if (/\b(connected|spoke|talked|picked)\b/.test(s) && !/\b(not|no|un|never|didn'?t)[ -]?(connected|picked)/.test(s)) return 'connected';
  // Tried but not reached yet: common Indian CRM shorthand like NRF, RNR, DNP and switched off.
  if (/contact|connect|call|follow|reach|attempt|talk|answer|respon|pick|switch(ed)? off|busy|ringing|\b(nrf|rnr|dnp|nr|cnr)\b/.test(s)) return 'contacted';
  return 'new';
}

/** Whose part of the journey a lost reason points at. */
export type ReasonGroup = 'wrongPeople' | 'noReach' | 'saidNo' | 'other';
export const REASON_GROUPS: { id: ReasonGroup; label: string; who: string; hint: string }[] = [
  { id: 'wrongPeople', label: 'Wrong people', who: 'Ads and the form', hint: 'Not eligible, wrong audience, fake or invalid: they could never join' },
  { id: 'noReach', label: 'Could not reach', who: 'Calling', hint: 'Never picked up, switched off, no response' },
  { id: 'saidNo', label: 'Said no', who: 'Pitch and offer', hint: 'Not interested, fee, timing, parents, joined elsewhere' },
  { id: 'other', label: 'Other or unclear', who: 'Recording', hint: '"Other", and reasons that say nothing' },
];
/** A first guess from the words of a reason. The owner can change it. */
export function guessReason(reason: string): ReasonGroup {
  const s = reason.toLowerCase();
  if (/eligib|wrong|audience|invalid|fake|junk|spam|duplicate|test lead|relevant|no requirement|not required|disqualif/.test(s)) return 'wrongPeople';
  if (/reach|respon|answer|pick|switch|busy|ring|tried|not connect|\b(nrf|rnr|dnp|cnr)\b/.test(s)) return 'noReach';
  if (/interest|fee|price|cost|expens|afford|money|budget|competitor|elsewhere|joined|institute|college|timing|time|later|parent|family|job|guarantee|placement|trust|distance|location|online|offline|batch|course/.test(s)) return 'saidNo';
  return 'other';
}

/** Fields Puppy reads from each lead. No names, phone numbers or emails are ever read or kept. */
export const CRM_FIELDS = [
  { id: 'id', label: 'Lead ID', need: true, hint: 'Unique for each lead' },
  { id: 'created', label: 'Created date', need: true, hint: 'When the lead came in' },
  { id: 'campaign', label: 'Campaign name', need: false, hint: 'The ad campaign name, or the source like "website"' },
  { id: 'campaignId', label: 'Campaign ID', need: false, hint: 'The ad network\'s campaign ID, if your CRM keeps it' },
  { id: 'adId', label: 'Ad ID', need: false, hint: 'The ad network\'s ad ID, if your CRM keeps it' },
  { id: 'stage', label: 'Stage', need: true, hint: 'Where the lead is now, like "Demo" or "Admitted"' },
  { id: 'fee', label: 'Fee collected', need: false, hint: 'Amount the student has paid so far, if your CRM keeps it' },
  { id: 'source', label: 'Source', need: false, hint: 'Where the lead came from, like website, walk-in or meta_form, if your CRM keeps it apart from the campaign' },
  { id: 'counselor', label: 'Counsellor', need: false, hint: 'Who handles the lead: the staff member\'s name only' },
  { id: 'firstCall', label: 'First call time', need: false, hint: 'Date and time of the first call to the lead, to measure speed' },
  { id: 'lostReason', label: 'Lost reason', need: false, hint: 'Why a lost lead was lost, like "Fee too high"' },
  { id: 'stageAt', label: 'Stage change time', need: false, hint: 'When the lead moved to its stage. Without it, Puppy notes each change it sees when it reads the CRM' },
] as const;
export type CrmField = (typeof CRM_FIELDS)[number]['id'];
export type CrmMapping = Record<CrmField, string>;
/** One lead as Puppy keeps it. */
export interface CrmRow { id: string; created: string; campaign: string; campaignId: string; adId: string; stage: string; fee: string; source?: string; counselor?: string; firstCall?: string; lostReason?: string; stageAt?: string }

export interface CrmDto {
  provider: CrmProvider | null;
  url: string; authHeader: string; tokenSaved: boolean; recordsPath: string;
  mapping: CrmMapping;
  /** Stage names found in the client's leads, with how many leads are in each, and the step each counts as. */
  stages: { name: string; leads: number; step: FunnelStep }[];
  /** Why lost leads were lost, with the group each counts in. A specific lost stage, like "Not eligible", counts as a reason. */
  reasons: { name: string; leads: number; group: ReasonGroup }[];
  /** Campaign names in the CRM that are no campaign's own name, with the campaign the owner linked each to ('' when none). */
  names: { name: string; leads: number; campaignId: string }[];
  /** What a name can be linked to. */
  campaigns: { id: string; name: string; network: LiveNetwork }[];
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
  /** The most all ads created in Puppy may spend in a day together, in the main currency. Null means no limit. Missing means the owner never chose: see dailyLimitOf. */
  dailyBudgetLimit?: number | null;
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

/** Until the owner chooses, rupee workspaces start with a limit, so a typing mistake cannot become a large budget. */
export const DEFAULT_DAILY_LIMIT_INR = 5000;
export const dailyLimitOf = (s: Pick<PerformanceSettings, 'dailyBudgetLimit'>, currency: string): number | null =>
  s.dailyBudgetLimit !== undefined ? s.dailyBudgetLimit : currency === 'INR' ? DEFAULT_DAILY_LIMIT_INR : null;

export interface AlertDto { id: string; kind: AlertKind; urgent: boolean; title: string; detail: string; day: string; at: string; dismissed: boolean }

export interface BriefCampaign {
  key: string; name: string; network: LiveNetwork; running: boolean;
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

/** A course or product the client sells. The money side decides what a lead or an admission may cost. */
export interface ProductInput {
  name: string;
  /** What one student pays, in the main currency. */
  fee: number;
  /** Cost to teach or deliver to one student. */
  deliveryCost: number;
  /** Other selling cost per student, such as counselor pay or tools. */
  otherCost: number;
  /** Profit wanted from each student, after the costs above and the ads. */
  profitWanted: number;
  /** Campaigns that sell this product, by the ad network's campaign ID. */
  campaigns: { id: string; name: string }[];
}
export interface ProductDto extends ProductInput { id: string; affordable: number }
/** The most one paid admission may cost in ads: what is left of the fee after costs and the profit wanted. */
export const affordablePerAdmission = (p: Pick<ProductInput, 'fee' | 'deliveryCost' | 'otherCost' | 'profitWanted'>) =>
  p.fee - p.deliveryCost - p.otherCost - p.profitWanted;

/** Step-to-step rates, in percent: lead to qualified, qualified to demo booked, booked to attended, attended to joined. */
export interface FunnelRates { qualified: number; demoBooked: number; demoAttended: number; joined: number }
export const RATE_STEPS: { id: keyof FunnelRates; label: string }[] = [
  { id: 'qualified', label: 'Lead to qualified' },
  { id: 'demoBooked', label: 'Qualified to demo booked' },
  { id: 'demoAttended', label: 'Demo booked to attended' },
  { id: 'joined', label: 'Demo attended to joined' },
];
/** Starting estimates for when there is no data and nothing typed: the illustrative numbers in CodeBegun's playbook. Always shown as estimates. */
export const ESTIMATE_RATES: FunnelRates = { qualified: 40, demoBooked: 50, demoAttended: 60, joined: 25 };
export type RateSource = 'own' | 'typed' | 'estimate';
export type CounselorMethod = 'capacity' | 'crm' | 'fixed';
export interface PlanningSettings {
  /** Where plans take funnel rates from. 'own' falls back to typed rates while the client's data is too thin. */
  rateSource: RateSource;
  rates: FunnelRates;
  counselorMethod: CounselorMethod;
  /** New leads one counselor can call within the first-call target in a working day. */
  leadsPerCounselor: number;
  /** The fixed rule: one counselor for this many new leads a day. */
  fixedLeadsPerCounselor: number;
  workStart: string; workEnd: string;
  /** Days a lead needs before it is fair to judge whether it joined. */
  lagDays: number;
  /** The biggest budget increase Puppy suggests at once, in percent a week. */
  budgetStep: number;
  /** Extra leads planned on top of the math, in percent. */
  safetyMargin: number;
}
export const DEFAULT_PLANNING: PlanningSettings = {
  rateSource: 'own', rates: { ...ESTIMATE_RATES }, counselorMethod: 'capacity',
  leadsPerCounselor: 40, fixedLeadsPerCounselor: 30, workStart: '09:00', workEnd: '19:00',
  lagDays: 21, budgetStep: 20, safetyMargin: 20,
};
/** Below this many judged leads, the client's own rates are shown but not trusted on their own. */
export const MIN_OWN_LEADS = 100;
export interface OwnRates {
  /** Leads from ad campaigns, created 90 to lagDays days ago, so they had time to move. */
  leads: number;
  counts: { qualified: number; demoBooked: number; demoAttended: number; joined: number; lost: number };
  rates: Record<keyof FunnelRates, number | null>;
  from: string; to: string;
  enough: boolean;
}
export interface PlanningDto {
  settings: PlanningSettings;
  own: OwnRates | null;
  products: ProductDto[];
  /** Campaigns from the last 90 days, to link to products. */
  campaigns: { id: string; name: string; network: LiveNetwork }[];
  currency: string;
}

/** The report's call on a campaign. Advice only: nothing changes in the ad account. */
export type Verdict = 'increase' | 'keep' | 'fix' | 'cut' | 'wait';
export const VERDICTS: Record<Verdict, { label: string; hint: string }> = {
  increase: { label: 'Increase', hint: 'Brings admissions or serious leads well under what you can afford' },
  keep: { label: 'Keep', hint: 'Close to what you can afford' },
  fix: { label: 'Fix', hint: 'Costs more than it should, or a step after the lead is weak' },
  cut: { label: 'Cut', hint: 'Costs far more than you can afford' },
  wait: { label: 'Wait', hint: 'Too few old-enough leads to judge yet' },
};
/** A step between a lead and a paid admission, with the rate the client's plans expect. */
export type ReportStepId = 'intake' | keyof FunnelRates;
export interface ReportStep { id: ReportStepId; label: string; from: number; to: number; rate: number | null; target: number | null; weakest: boolean; fix: string }
export interface ReportCampaign {
  key: string; name: string; network: LiveNetwork; account: string; running: boolean;
  spend: number; platformLeads: number; dailySpend: number;
  crm: { leads: number; connected: number; qualified: number; demoBooked: number; demoAttended: number; joined: number; fees: number };
  costPerLead: number | null; costPerQualified: number | null; costPerAdmission: number | null;
  product: string | null;
  /** What the verdict compared against: an admission or a qualified lead, from a product's numbers or the client's own average. */
  target: { value: number; basis: 'admission' | 'qualified'; from: 'product' | 'average' } | null;
  verdict: Verdict; reason: string; suggestion: string;
  /** A suggested new daily budget, only for Increase and Cut. */
  newDaily: number | null;
}
/** One ad, judged on the deepest step with enough leads across all ads: admission, demo, or spoke to. */
export type AdBasis = 'admission' | 'demo' | 'connected';
export interface ReportAd {
  key: string; name: string; campaign: string; network: LiveNetwork; running: boolean;
  spend: number; platformLeads: number;
  crm: { leads: number; connected: number; demo: number; joined: number };
  costPerLead: number | null; costPerConnected: number | null; costPerDemo: number | null; costPerAdmission: number | null;
  verdict: Verdict; reason: string;
  /** Why, for a plain sentence: cheap or costly against the average, leads leaking before the CRM, money spent for none, or too few to judge. */
  why: 'cheap' | 'costly' | 'leak' | 'none' | 'few';
}
export interface ReportAccount { id: string; name: string; network: LiveNetwork; spend: number; platformLeads: number; costPerLead: number | null; leads: number; qualified: number; joined: number; costPerAdmission: number | null }
export type IssueOwner = 'Founder' | 'Performance marketer' | 'Sales manager' | 'Counselors' | 'Engineering';
export interface ReportIssue {
  key: string; title: string; detail: string; action: string;
  /** Who usually owns this, from the playbook. The person typed in below wins. */
  role: IssueOwner;
  owner: string; due: string | null; done: boolean;
}
export interface ReportDto {
  currency: string; day: string;
  /** Leads created in this window are judged: old enough to have moved. Spend is from the same days.
   * It starts no earlier than the first day Puppy has spend for an account, and each account's leads count from its own first day. */
  from: string; to: string; lagDays: number;
  crmConnected: boolean;
  rates: { used: FunnelRates; source: RateSource };
  campaigns: ReportCampaign[];
  /** Each ad with spend in the window. Only CRM leads that carry the ad's ID count towards it. */
  ads: { rows: ReportAd[]; basis: AdBasis; average: number | null; withoutAd: number; leads: number; from: string };
  /** Steps are measured against the typed targets, or the starting estimates when those are chosen. */
  funnel: { spend: number; platformLeads: number; fees: number; steps: ReportStep[]; targetSource: 'typed' | 'estimate' };
  accounts: ReportAccount[];
  issues: ReportIssue[];
  month: { budget: number | null; projected: number };
  budgetStep: number;
}

/** Where leads and money are lost, across every lead in the CRM, not only ad leads. Diagnosis only: it changes nothing. */
export type LeakStepId = 'spoke' | 'demo' | 'joined';
export interface LeakStep {
  id: LeakStepId; label: string;
  /** Leads that reached the step before, and this one. */
  from: number; to: number; rate: number | null;
  /** Ad money spent on the paid leads that stopped before this step. Null without ad spend to share out. */
  money: number | null;
  /** The step with the lowest pass rate, among steps with enough leads to say so. */
  weakest: boolean;
}
export type SpeedBucket = 'under5' | 'under60' | 'sameDay' | 'later' | 'never';
export const SPEED_LABELS: Record<SpeedBucket, string> = {
  under5: 'Within 5 minutes', under60: '5 to 60 minutes', sameDay: '1 to 24 hours', later: 'After a day', never: 'Never called',
};
export interface LeakGroup { name: string; leads: number; spoke: number; demo: number; joined: number }
export interface LeaksDto {
  currency: string; from: string; to: string; lagDays: number;
  journey: { leads: number; notReached: number; lost: number; spoke: number; demo: number; joined: number };
  steps: LeakStep[];
  money: { spend: number; paidLeads: number; perLead: number | null; perJoined: number | null; joinedPaid: number };
  sources: (LeakGroup & { paid: boolean })[];
  /** Each ad campaign as the CRM names it. Null when the CRM keeps no source apart from the campaign: then the sources are the campaigns. */
  campaigns: (LeakGroup & { paid: boolean })[] | null;
  /** Null when the CRM does not share first call times. */
  speed: { recentFrom: string; median: number | null; under5: number | null; called: number; buckets: (LeakGroup & { id: SpeedBucket })[] } | null;
  /** Null when the CRM does not share who handles each lead. */
  counselors: (LeakGroup & { median: number | null })[] | null;
  /** Null when no lost lead has a reason, neither in a reason field nor in a specific lost stage. */
  lostReasons: {
    reasons: { name: string; leads: number; group: ReasonGroup }[];
    groups: { id: ReasonGroup; leads: number }[];
    /** Lost leads with no reason at all. */
    without: number;
    /** How far lost leads had got before they were lost, from the stages Puppy has seen. Unknown when Puppy only ever saw them lost. */
    stoppedAt: { notSpoke: number; spoke: number; demo: number; unknown: number };
    /** Campaigns with the most lost leads, and why. */
    campaigns: ({ name: string; lost: number; without: number } & Record<ReasonGroup, number>)[];
    /** Each counsellor's lost leads and how many have no reason. */
    counselors: { name: string; lost: number; without: number }[];
  } | null;
  /** Open leads that have sat in one stage too long, by where they are. */
  stuck: {
    /** The oldest stage time Puppy knows, so the owner sees how long it has been watching. Null before any. */
    since: string | null; fromCrm: boolean; days: number; total: number;
    steps: { id: 'notReached' | 'spoke' | 'demo'; leads: number }[];
    counselors: { name: string; notReached: number; spoke: number; demo: number }[];
  };
}
