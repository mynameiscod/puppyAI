/**
 * Plan a batch: work backwards from the seats to the leads, ads, counselors, budget and channels needed.
 * Plain arithmetic on the client's own numbers, so every figure can be checked by hand. The same function
 * runs in the browser for the live preview and on the server when a plan is saved.
 */
import {
  ESTIMATE_RATES, RATE_STEPS, affordablePerAdmission,
  type FunnelRates, type OwnRates, type PlanningSettings, type ProductDto, type RateSource,
} from './performance';
import type { IdeaLanguage } from './types';

export type PlanChannel = 'meta' | 'google';
export type PlanMode = 'online' | 'offline' | 'hybrid';
export interface PlanMoney { name: string; fee: number; deliveryCost: number; otherCost: number; profitWanted: number }
export interface PlanInput {
  name: string;
  /** A saved product, or null to use the typed numbers below. */
  productId: string | null;
  product: PlanMoney;
  startDate: string; startTime: string; seats: number;
  mode: PlanMode; city: string; language: IdeaLanguage;
  channels: PlanChannel[];
  /** The most the owner wants to spend on this batch. Null means no limit. */
  maxBudget: number | null;
  rateSource: RateSource;
  /** Cost per lead the owner expects, instead of the one from their data. */
  cplOverride: number | null;
  /** The ad campaigns that run this batch, to compare the plan with what happened. Older plans have none. */
  campaigns?: PlanCampaign[];
}
export interface PlanCampaign { id: string; name: string }

export interface ChannelStats {
  network: PlanChannel; connected: boolean;
  /** The last 90 days of the connected accounts. */
  spend: number; leads: number; cpl: number | null;
  /** Cheapest and dearest month's cost per lead, of months with at least 30 leads. */
  bestCpl: number | null; worstCpl: number | null;
}
export interface PlanContext {
  currency: string; today: string;
  planning: PlanningSettings;
  own: OwnRates | null;
  products: ProductDto[];
  channels: ChannelStats[];
  crm: { connected: boolean; matchedShare: number | null };
  /** From the competitor ads Puppy keeps: how long ads that kept running lasted, and how many ads each advertiser runs. */
  competitors: { longRunDays: number | null; activePerAdvertiser: number | null; sample: number };
  monthlyBudget: number | null; minSpend: number;
  /** Campaigns from the last 90 days, to link to a plan. */
  campaigns: (PlanCampaign & { network: PlanChannel })[];
}

export type CheckStatus = 'ok' | 'missing' | 'check';
export interface PlanCheck { key: string; label: string; status: CheckStatus; detail: string }
export interface PlanScenario { id: 'best' | 'expected' | 'worst'; label: string; cpl: number; total: number; daily: number; perAdmission: number }
export interface PlanResult {
  rates: FunnelRates; rateSource: RateSource; oneIn: number;
  funnel: { seats: number; attended: number; booked: number; qualified: number; leads: number; withMargin: number };
  timeline: {
    adsStart: string; adsEnd: string; adsDays: number; compressed: boolean; impossible: boolean;
    leadsPerDay: number; weeks: { from: string; to: string; leads: number; total: number; demos: number }[];
    milestones: { date: string; label: string }[];
  };
  budget: {
    cpl: number; cplSource: 'own' | 'typed' | 'estimate';
    scenarios: PlanScenario[];
    channels: { network: PlanChannel; share: number; leads: number; cpl: number; total: number; daily: number }[];
    reserve: number; total: number; daily: number;
    affordable: number | null; perAdmission: number;
    revenue: number; profitAfterAds: number;
    overAffordable: boolean; overMax: boolean; overCeiling: boolean;
  };
  ads: {
    angles: number; refreshDays: number; refreshFrom: 'competitors' | 'default'; rounds: number;
    channels: { network: PlanChannel; groups: number; ads: number; total: number; note: string }[];
    total: number;
  };
  counselors: { method: PlanningSettings['counselorMethod']; leadsPerDay: number; busyDay: number; needed: number; callsPerDay: number; note: string };
  checklist: PlanCheck[];
  warnings: string[];
}

/** Example cost per lead from the CodeBegun playbook, used only when there is no data and nothing typed. */
export const ESTIMATE_CPL = 150;
/** The playbook's pilot split when a channel has no data: Meta 18,000 and Google 9,000 of 27,000. */
const DEFAULT_SHARE: Record<PlanChannel, number> = { meta: 2, google: 1 };
const ANGLES = 3;

const day = (s: string) => new Date(`${s}T00:00:00Z`).getTime();
export const planAddDays = (s: string, n: number) => new Date(day(s) + n * 864e5).toISOString().slice(0, 10);
const between = (a: string, b: string) => Math.round((day(b) - day(a)) / 864e5);
const up = (n: number) => Math.ceil(n - 1e-9);
const round = (n: number) => Math.round(n);

export function planMoney(input: PlanInput, products: ProductDto[]): PlanMoney & { saved: boolean } {
  const p = input.productId ? products.find((x) => x.id === input.productId) : null;
  return p ? { name: p.name, fee: p.fee, deliveryCost: p.deliveryCost, otherCost: p.otherCost, profitWanted: p.profitWanted, saved: true } : { ...input.product, saved: false };
}

export function planRates(source: RateSource, ctx: Pick<PlanContext, 'own' | 'planning'>): { rates: FunnelRates; source: RateSource } {
  if (source === 'estimate') return { rates: { ...ESTIMATE_RATES }, source };
  if (source === 'own' && ctx.own?.enough) {
    return { rates: Object.fromEntries(RATE_STEPS.map((r) => [r.id, ctx.own!.rates[r.id] || ctx.planning.rates[r.id]])) as unknown as FunnelRates, source: 'own' };
  }
  return { rates: { ...ctx.planning.rates }, source: 'typed' };
}

export function computePlan(input: PlanInput, ctx: PlanContext): PlanResult {
  const warnings: string[] = [];
  const f = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: ctx.currency, maximumFractionDigits: 0 }).format(Math.round(n));
  const d = (s: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${s}T00:00:00Z`));
  const money = planMoney(input, ctx.products);
  const { rates, source } = planRates(input.rateSource, ctx);
  if (input.rateSource === 'own' && source === 'typed') warnings.push('Your own data is too thin to plan on yet, so this plan uses the rates you typed.');
  if (source === 'estimate') warnings.push('Funnel rates are starting estimates, not your numbers. Treat every figure as a rough guide.');

  // Backwards from the seats, one step at a time.
  const seats = Math.max(1, round(input.seats));
  const attended = up(seats / (rates.joined / 100));
  const booked = up(attended / (rates.demoAttended / 100));
  const qualified = up(booked / (rates.demoBooked / 100));
  const leads = up(qualified / (rates.qualified / 100));
  const withMargin = up(leads * (1 + ctx.planning.safetyMargin / 100));
  const oneIn = Math.round(leads / seats);

  // Ads stop 3 days before the batch, so the last leads can still be called and booked.
  // They run for the usual time from lead to admission (the wait), at least two weeks.
  const adsEnd = planAddDays(input.startDate, -3);
  const usual = Math.max(14, ctx.planning.lagDays);
  const earliest = planAddDays(ctx.today, 2); // two days to get the ads and the checklist ready
  let adsStart = planAddDays(adsEnd, -(usual - 1));
  const compressed = adsStart < earliest;
  if (compressed) adsStart = earliest;
  const adsDays = Math.max(0, between(adsStart, adsEnd) + 1);
  const impossible = adsDays < 5;
  if (impossible) warnings.push('The batch is too soon to fill with ads: fewer than 5 days of ads are left before it. Pick a later date.');
  else if (compressed) warnings.push(`Only ${adsDays} days of ads before the batch, against the usual ${usual}. Each day needs more leads, so cost per lead may rise.`);
  const days = Math.max(1, adsDays);
  const leadsPerDay = up(withMargin / days);

  const weeks: PlanResult['timeline']['weeks'] = [];
  let total = 0;
  for (let from = adsStart; adsDays > 0 && from <= adsEnd; from = planAddDays(from, 7)) {
    const to = planAddDays(from, 6) < adsEnd ? planAddDays(from, 6) : adsEnd;
    const n = between(from, to) + 1;
    const wl = Math.min(withMargin - total, up((withMargin * n) / days));
    total += wl;
    weeks.push({ from, to, leads: wl, total, demos: up((booked * n) / days) });
  }
  const milestones = [
    { date: ctx.today, label: 'Get ready: go through the checklist below, write the ads and brief the counselors' },
    { date: adsStart, label: 'Ads go live' },
    ...weeks.slice(1).map((w) => ({ date: w.from, label: 'Weekly review: Performance → Report, and move money from Cut to Increase' })),
    { date: adsEnd, label: 'Stop new ads; keep calling and holding demos' },
    { date: input.startDate, label: `Batch starts${input.startTime ? ` at ${input.startTime}` : ''}` },
  ].filter((m) => m.date >= ctx.today);

  // Cost per lead: what the owner typed, else their own last 90 days for the chosen channels, else the playbook example.
  const chosen = ctx.channels.filter((c) => input.channels.includes(c.network));
  const withData = chosen.filter((c) => c.leads >= 30 && c.cpl);
  const ownLeads = withData.reduce((t, c) => t + c.leads, 0), ownSpend = withData.reduce((t, c) => t + c.spend, 0);
  const cplSource: PlanResult['budget']['cplSource'] = input.cplOverride ? 'typed' : withData.length ? 'own' : 'estimate';
  const cpl = input.cplOverride ?? (withData.length ? ownSpend / ownLeads : ESTIMATE_CPL);
  if (cplSource === 'estimate') warnings.push(`No cost per lead from your accounts, so ${f(ESTIMATE_CPL)} a lead is used, an example from the playbook. Type your own expected cost per lead for a better plan.`);

  // Leads split by where the owner's leads come from today, when every chosen channel has data; otherwise the playbook's 2 to 1.
  const picked = input.channels.length ? input.channels : (['meta'] as PlanChannel[]);
  const allData = picked.every((c) => withData.some((x) => x.network === c));
  const weights = picked.map((c) => (allData ? withData.find((x) => x.network === c)!.leads : DEFAULT_SHARE[c]));
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;
  const channels = picked.map((network, i) => {
    const share = weights[i]! / wsum, chLeads = up(withMargin * share);
    const own = withData.find((x) => x.network === network);
    const chCpl = input.cplOverride ?? own?.cpl ?? cpl;
    const t = round(chLeads * chCpl);
    return { network, share: Math.round(share * 100), leads: chLeads, cpl: round(chCpl), total: t, daily: round(t / days) };
  });
  const media = channels.reduce((t, c) => t + c.total, 0);
  // Retargeting reserve: 10%, used only once enough people have seen the ads and tracking works (playbook).
  const reserve = picked.includes('meta') ? round(media * 0.1) : 0;
  const totalBudget = media + reserve;
  const daily = round(totalBudget / days);
  const affordableRaw = affordablePerAdmission(money);
  const affordable = money.fee > 0 ? affordableRaw : null;
  const perAdmission = round(totalBudget / seats);

  const bests = withData.map((c) => (c.bestCpl && c.cpl ? c.bestCpl / c.cpl : null)).filter((x): x is number => !!x);
  const worsts = withData.map((c) => (c.worstCpl && c.cpl ? c.worstCpl / c.cpl : null)).filter((x): x is number => !!x);
  const bestF = !input.cplOverride && bests.length ? Math.min(1, Math.min(...bests)) : 0.8;
  const worstF = !input.cplOverride && worsts.length ? Math.max(1, Math.max(...worsts)) : 1.3;
  const scenario = (id: PlanScenario['id'], label: string, f: number): PlanScenario => {
    const t = round(totalBudget * f);
    return { id, label, cpl: round(cpl * f), total: t, daily: round(t / days), perAdmission: round(t / seats) };
  };
  const scenarios = [
    scenario('best', bests.length && !input.cplOverride ? 'As in your cheapest month' : 'If leads cost 20% less', bestF),
    scenario('expected', 'Expected', 1),
    scenario('worst', worsts.length && !input.cplOverride ? 'As in your dearest month' : 'If leads cost 30% more', worstF),
  ];
  const overAffordable = affordable !== null && perAdmission > affordable;
  if (affordable !== null && affordable <= 0) warnings.push(`${money.name || 'This product'} leaves nothing for ads after its costs and the profit wanted.`);
  else if (overAffordable) warnings.push(`Ads would cost about ${f(perAdmission)} per admission, above the ${f(affordable!)} ${money.name || 'the course'} allows. Improve the weakest step in the Report first, or plan fewer seats.`);
  const overMax = input.maxBudget !== null && totalBudget > input.maxBudget;
  if (overMax) warnings.push(`The expected budget of ${f(totalBudget)} is above your limit of ${f(input.maxBudget!)} for this batch.`);
  const overCeiling = ctx.monthlyBudget !== null && daily * 30 > ctx.monthlyBudget;
  if (overCeiling) warnings.push(`At ${f(daily)} a day this batch alone would pass your monthly ceiling of ${f(ctx.monthlyBudget!)}.`);

  // Ads: three messages (the playbook's two or three distinct angles), a picture and a short video for each.
  // Meta ads tire and are replaced; Google search ads are text and are only refreshed when they stop working.
  const refreshFrom = ctx.competitors.longRunDays ? 'competitors' : 'default';
  const refreshDays = Math.min(30, Math.max(10, ctx.competitors.longRunDays ?? 14));
  const rounds = Math.max(1, up(days / refreshDays));
  const adChannels = channels.map((c) => {
    if (c.network === 'google') return { network: c.network, groups: ANGLES, ads: ANGLES * 2, total: ANGLES * 2, note: `${ANGLES} ad groups, one per search theme, each with 2 responsive search ads.` };
    const groups = Math.min(ANGLES, Math.max(1, Math.floor(c.daily / Math.max(1, ctx.minSpend))));
    return { network: c.network, groups, ads: groups * 2, total: groups * 2 * rounds, note: `${groups} ad set${groups === 1 ? '' : 's'} (at least ${f(ctx.minSpend)} a day each), each with a picture and a short video; new ones every ${refreshDays} days${rounds > 1 ? `, ${rounds} rounds` : ''}.` };
  });

  // Counselors: busy days bring about one and a half times the average.
  const busyDay = up(leadsPerDay * 1.5);
  const method = ctx.planning.counselorMethod;
  const needed = method === 'fixed' ? Math.max(1, up(leadsPerDay / ctx.planning.fixedLeadsPerCounselor)) : Math.max(1, up(busyDay / ctx.planning.leadsPerCounselor));
  const counselors = {
    method, leadsPerDay, busyDay, needed, callsPerDay: leadsPerDay * 3,
    note: method === 'fixed'
      ? `One counselor for every ${ctx.planning.fixedLeadsPerCounselor} new leads a day.`
      : `Each handles ${ctx.planning.leadsPerCounselor} new leads a day, sized for busy days of about ${busyDay}. Leads after ${ctx.planning.workEnd} wait until ${ctx.planning.workStart}: add an evening shift to keep the 5-minute first call.`,
  };

  const conn = (n: PlanChannel) => ctx.channels.find((c) => c.network === n)?.connected ?? false;
  const checklist: PlanCheck[] = [
    ...picked.map((n): PlanCheck => ({ key: `account:${n}`, label: n === 'meta' ? 'Meta ad account connected to Puppy' : 'Google Ads account connected to Puppy', status: conn(n) ? 'ok' : 'missing', detail: conn(n) ? 'Puppy reads it every hour.' : 'Connect it under Ad networks, or this channel cannot be watched.' })),
    ...(picked.includes('meta') ? [{ key: 'page', label: 'Facebook page and Instagram account for the ads', status: 'check' as CheckStatus, detail: 'The page the ads run from, with the course details on it.' }] : []),
    { key: 'form', label: 'Lead form or landing page tested', status: 'check', detail: 'Short form: name, phone, course, goal. Send a test lead and see it arrive once in the CRM.' },
    { key: 'crm', label: 'CRM connected to Puppy', status: ctx.crm.connected ? 'ok' : 'missing', detail: ctx.crm.connected ? 'Admissions can be counted against this plan.' : 'Connect it under Performance settings, or Puppy cannot tell how the plan is going.' },
    { key: 'tags', label: 'Each lead keeps its campaign', status: ctx.crm.matchedShare === null ? 'check' : ctx.crm.matchedShare >= 0.5 ? 'ok' : 'missing', detail: ctx.crm.matchedShare === null ? 'The CRM must keep the ad campaign name or ID on every ad lead.' : `${Math.round(ctx.crm.matchedShare * 100)}% of CRM leads match an ad campaign today.` },
    { key: 'product', label: 'Fee and costs known', status: money.fee > 0 ? 'ok' : 'missing', detail: money.saved ? `From the saved product ${money.name}.` : money.fee > 0 ? 'Typed into this plan.' : 'Add the fee so Puppy can tell what an admission may cost.' },
    { key: 'counselors', label: `${needed} counselor${needed === 1 ? '' : 's'} free from ${d(adsStart)}`, status: 'check', detail: 'Named, trained on the course, with the CRM and a phone ready.' },
    { key: 'demos', label: `Demo slots for about ${weeks[0]?.demos ?? 0} people a week`, status: 'check', detail: 'Fixed slots counselors can book on the first call; a trainer for each.' },
    { key: 'whatsapp', label: 'WhatsApp number for reminders', status: 'check', detail: 'Reminders the day before and an hour before each demo, only to people who agreed.' },
    { key: 'consent', label: 'Consent and opt-out on the form', status: 'check', detail: 'Say how you will contact them, and stop when they ask.' },
    { key: 'budget', label: `Budget of ${f(totalBudget)} approved`, status: 'check', detail: `About ${f(daily)} a day from ${d(adsStart)} to ${d(adsEnd)}, with a cap set in the ad account.` },
  ];

  return {
    rates, rateSource: source, oneIn,
    funnel: { seats, attended, booked, qualified, leads, withMargin },
    timeline: { adsStart, adsEnd, adsDays, compressed, impossible, leadsPerDay, weeks, milestones },
    budget: {
      cpl: round(cpl), cplSource, scenarios, channels, reserve, total: totalBudget, daily,
      affordable, perAdmission, revenue: seats * money.fee,
      profitAfterAds: seats * (money.fee - money.deliveryCost - money.otherCost) - totalBudget,
      overAffordable, overMax, overCeiling,
    },
    ads: { angles: ANGLES, refreshDays, refreshFrom, rounds, channels: adChannels, total: adChannels.reduce((t, c) => t + c.total, 0) },
    counselors, checklist, warnings,
  };
}

export interface PlanDto {
  id: string; input: PlanInput; result: PlanResult;
  /** Manual checklist items the owner ticked. */
  ticked: string[];
  createdBy: string; createdAt: string; updatedAt: string;
  /** How it is going, for a saved plan. */
  actual?: PlanActual | null;
}

// ---- Plan vs actual ----

export type PlanPace = 'no_campaigns' | 'not_started' | 'ahead' | 'on_track' | 'behind' | 'finished';
export const PACE: Record<PlanPace, { label: string; tone: 'good' | 'warn' | 'bad' | 'quiet' }> = {
  no_campaigns: { label: 'No campaigns linked', tone: 'quiet' },
  not_started: { label: 'Not started', tone: 'quiet' },
  ahead: { label: 'Ahead', tone: 'good' },
  on_track: { label: 'On track', tone: 'good' },
  behind: { label: 'Behind', tone: 'bad' },
  finished: { label: 'Ads finished', tone: 'quiet' },
};
/** What happened, read from the ad accounts and the CRM for the plan's campaigns. */
export interface ActualRaw {
  /** The last full day: yesterday in the client's time zone. */
  asOf: string;
  /** Spend and ad leads per day, from the first day of ads. */
  days: { date: string; spend: number; leads: number }[];
  crm: { connected: boolean; days: { date: string; leads: number }[]; qualified: number; booked: number; attended: number; joined: number; fees: number };
}
export interface PlanActualStep { id: keyof FunnelRates; label: string; plan: number; actual: number | null; from: number; to: number; used: 'actual' | 'plan'; weak: boolean }
export interface PlanActual {
  pace: PlanPace; asOf: string; elapsed: number; daysLeft: number;
  toDate: { planLeads: number; leads: number; planSpend: number; spend: number; crmLeads: number; cpl: number | null; planCpl: number };
  weeks: { from: string; to: string; planLeads: number; leads: number; spend: number; crmLeads: number; future: boolean }[];
  steps: PlanActualStep[];
  projected: { leads: number; admissions: number };
  joined: number; fees: number;
  advice: string[];
}

const STEP_NAME: Record<keyof FunnelRates, string> = { qualified: 'Leads qualified', demoBooked: 'Booked a demo', demoAttended: 'Attended the demo', joined: 'Joined' };
/** Below this many people at a step, its rate is too noisy to trust. */
const STEP_MIN = 20;

/**
 * Compares a saved plan with what happened so far. Students take weeks to decide, so while ads still run
 * the later steps (attending and joining) use the plan's rates; the real ones count once the ads stop.
 */
export function comparePlan(input: PlanInput, plan: PlanResult, raw: ActualRaw, opts: { currency: string; safetyMargin: number }): PlanActual {
  const f = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: opts.currency, maximumFractionDigits: 0 }).format(Math.round(n));
  const d = (s: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${s}T00:00:00Z`));
  const c = (n: number) => new Intl.NumberFormat('en-IN').format(n);
  const { adsStart, adsEnd, adsDays } = plan.timeline;
  const days = Math.max(1, adsDays);
  const asOf = raw.asOf;
  const started = asOf >= adsStart, over = asOf >= adsEnd;
  const elapsed = started ? Math.min(days, between(adsStart, over ? adsEnd : asOf) + 1) : 0;
  const daysLeft = started ? Math.max(0, between(asOf, adsEnd)) : days;
  const inRange = <T extends { date: string }>(xs: T[], a: string, b: string) => xs.filter((x) => x.date >= a && x.date <= b);
  const sum = <T,>(xs: T[], k: (x: T) => number) => xs.reduce((t, x) => t + k(x), 0);

  const seen = inRange(raw.days, adsStart, asOf);
  const leads = sum(seen, (x) => x.leads), spend = Math.round(sum(seen, (x) => x.spend));
  const crmLeads = raw.crm.connected ? sum(inRange(raw.crm.days, adsStart, asOf), (x) => x.leads) : 0;
  const media = plan.budget.total - plan.budget.reserve;
  const planLeads = Math.round((plan.funnel.withMargin * elapsed) / days);
  const planSpend = Math.round((media * elapsed) / days);
  const planCpl = plan.funnel.withMargin ? Math.round(media / plan.funnel.withMargin) : 0;
  const cpl = leads ? Math.round(spend / leads) : null;

  const weeks = plan.timeline.weeks.map((w) => {
    const ws = inRange(raw.days, w.from, w.to);
    return {
      from: w.from, to: w.to, planLeads: w.leads, future: w.from > asOf,
      leads: sum(ws, (x) => x.leads), spend: Math.round(sum(ws, (x) => x.spend)),
      crmLeads: raw.crm.connected ? sum(inRange(raw.crm.days, w.from, w.to), (x) => x.leads) : 0,
    };
  });

  // The funnel starts from CRM leads when the CRM is connected, as the plan's rates do.
  const base = raw.crm.connected && crmLeads ? crmLeads : leads;
  const counts: [keyof FunnelRates, number, number][] = [
    ['qualified', base, raw.crm.qualified], ['demoBooked', raw.crm.qualified, raw.crm.booked],
    ['demoAttended', raw.crm.booked, raw.crm.attended], ['joined', raw.crm.attended, raw.crm.joined],
  ];
  const steps: PlanActualStep[] = counts.map(([id, from, to]) => {
    const actual = raw.crm.connected && from ? Math.round((to / from) * 100) : null;
    const late = id === 'demoAttended' || id === 'joined';
    const trusted = actual !== null && from >= STEP_MIN && (!late || over);
    return { id, label: STEP_NAME[id], plan: plan.rates[id], actual, from, to, used: trusted ? 'actual' : 'plan', weak: trusted && actual! < plan.rates[id] * 0.8 };
  });

  // Where the ads will end at today's pace, and the admissions that brings at the rates above.
  const projLeads = !started ? plan.funnel.withMargin : over || elapsed < 3 ? (over ? leads : plan.funnel.withMargin) : Math.round(leads + (leads / elapsed) * daysLeft);
  const intake = raw.crm.connected && leads ? Math.min(1, crmLeads / leads) : 1;
  const rateOf = (s: PlanActualStep) => (s.used === 'actual' ? s.actual! : s.plan) / 100;
  const admissions = Math.round((projLeads * intake * steps.reduce((t, s) => t * rateOf(s), 1)) / (1 + opts.safetyMargin / 100));

  let pace: PlanPace;
  if (!input.campaigns?.length) pace = 'no_campaigns';
  else if (!started) pace = 'not_started';
  else if (over) pace = 'finished';
  else {
    const r = planLeads ? leads / planLeads : 1;
    pace = r >= 1.1 ? 'ahead' : r >= 0.9 ? 'on_track' : 'behind';
  }

  const advice: string[] = [];
  if (pace === 'no_campaigns') advice.push('Pick the ad campaigns that run this batch, then save, so Puppy can compare the plan with what happens.');
  else if (pace === 'not_started') advice.push(`Ads are planned to start on ${d(adsStart)}. Puppy starts comparing from then.`);
  else {
    if (pace === 'behind' && daysLeft > 0) {
      const perDay = Math.ceil(Math.max(0, plan.funnel.withMargin - leads) / daysLeft);
      const at = cpl ?? planCpl;
      advice.push(`Leads are behind: ${c(leads)} against ${c(planLeads)} planned by now. To catch up you need about ${c(perDay)} a day for the ${daysLeft} days left, about ${f(perDay * at)} a day at today's cost per lead (the plan had ${f(media / days)}).`);
    }
    if (cpl !== null && leads >= 20 && cpl > planCpl * 1.2) advice.push(`Leads cost ${f(cpl)} against ${f(planCpl)} planned. See the Report for campaigns to cut and ones to grow.`);
    if (planSpend && spend > planSpend * 1.15) advice.push(`Spending runs ahead of the plan: ${f(spend)} against ${f(planSpend)} by now.`);
    if (!raw.crm.connected) advice.push('Connect the CRM under Performance settings to see qualified leads, demos and admissions here.');
    else if (leads >= 20 && crmLeads < leads * 0.7) advice.push(`Only ${c(crmLeads)} of ${c(leads)} ad leads reached the CRM. Check the form's link to the CRM.`);
    for (const s of steps.filter((x) => x.weak)) advice.push(`${s.label}: ${s.actual}% against ${s.plan}% planned. This step needs work first.`);
    if (over) advice.push(`Ads ended on ${d(adsEnd)}: ${raw.crm.joined} of ${plan.funnel.seats} seats joined so far${raw.crm.fees ? `, ${f(raw.crm.fees)} in fees` : ''}.`);
    else if (!advice.length) advice.push('On plan. Keep the weekly review on the Report.');
  }

  return {
    pace, asOf, elapsed, daysLeft,
    toDate: { planLeads, leads, planSpend, spend, crmLeads, cpl, planCpl },
    weeks, steps, projected: { leads: projLeads, admissions }, joined: raw.crm.joined, fees: raw.crm.fees, advice,
  };
}
