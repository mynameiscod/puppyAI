import type { LiveNetwork } from '@puppy/shared';
import {
  DEFAULT_PLANNING, ESTIMATE_RATES, MIN_OWN_LEADS, RATE_STEPS, affordablePerAdmission, guessStep, reached,
  type FunnelRates, type OwnRates, type RateSource, type PlanningDto, type PlanningSettings, type ProductDto,
} from '@puppy/shared';
import { CrmLead, Metric, Product, type Id } from '../models';
import { campaignKey, stageSteps } from './crm';
import { pickAccounts } from './dashboard';
import { addDays, todayIn } from './dates';

export function planningOf(tenant: { planning?: unknown } | null): PlanningSettings {
  const p = (tenant?.planning ?? {}) as Partial<PlanningSettings>;
  return { ...DEFAULT_PLANNING, ...p, rates: { ...DEFAULT_PLANNING.rates, ...(p.rates ?? {}) } };
}

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/** Campaigns that spent in the last 90 days, most spend first. */
export async function recentCampaigns(tenantId: Id, ids: Id[], day: string) {
  const rows = await Metric.aggregate<{ _id: { a: Id; c: string }; name: string; s: number }>([
    { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -89), $lte: day } } },
    { $sort: { date: 1 } },
    { $group: { _id: { a: '$accountId', c: '$campaignId' }, name: { $last: '$campaignName' }, s: { $sum: '$spendMicros' } } },
    { $sort: { s: -1 } },
  ]);
  return rows;
}

/**
 * The client's own step-to-step rates, from CRM leads that came from their ad campaigns.
 * Only leads old enough to have moved (created 90 to lagDays days ago) count.
 */
export async function ownRates(tenantId: Id, settings: PlanningSettings, now = new Date()): Promise<OwnRates | null> {
  const { tenant, accounts } = await pickAccounts(tenantId);
  if (!accounts.length) return null;
  const day = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const from = addDays(day, -89), to = addDays(day, -settings.lagDays);
  const campaigns = await recentCampaigns(tenantId, accounts.map((a) => a._id), day);
  const keys = [...new Set(campaigns.map((c) => campaignKey(c.name ?? '')).filter(Boolean))];
  const ids = campaigns.map((c) => c._id.c).filter(Boolean);
  const [steps, leads] = await Promise.all([
    stageSteps(tenantId),
    CrmLead.find({ tenantId, created: { $gte: from, $lte: to }, $or: [{ campaignKey: { $in: keys } }, { campaignId: { $in: ids } }] }).select('stage').lean(),
  ]);
  const counts = { qualified: 0, demoBooked: 0, demoAttended: 0, joined: 0, lost: 0 };
  for (const l of leads) {
    const step = steps.get(l.stage ?? '') ?? guessStep(l.stage ?? '');
    if (step === 'lost') counts.lost++;
    if (reached(step, 'qualified')) counts.qualified++;
    if (reached(step, 'demo_booked')) counts.demoBooked++;
    if (reached(step, 'demo_attended')) counts.demoAttended++;
    if (step === 'won') counts.joined++;
  }
  const rates: Record<keyof FunnelRates, number | null> = {
    qualified: pct(counts.qualified, leads.length), demoBooked: pct(counts.demoBooked, counts.qualified),
    demoAttended: pct(counts.demoAttended, counts.demoBooked), joined: pct(counts.joined, counts.demoAttended),
  };
  return { leads: leads.length, counts, rates, from, to, enough: leads.length >= MIN_OWN_LEADS && counts.joined >= 3 };
}

export function toProductDto(p: { _id: unknown; name: string; fee: number; deliveryCost?: number | null; otherCost?: number | null; profitWanted?: number | null; campaigns?: { id?: string | null; name?: string | null }[] }): ProductDto {
  const money = { fee: p.fee, deliveryCost: p.deliveryCost ?? 0, otherCost: p.otherCost ?? 0, profitWanted: p.profitWanted ?? 0 };
  return {
    id: String(p._id), name: p.name, ...money, affordable: affordablePerAdmission(money),
    campaigns: (p.campaigns ?? []).map((c) => ({ id: c.id ?? '', name: c.name ?? '' })),
  };
}

export async function buildPlanning(tenantId: Id, now = new Date()): Promise<PlanningDto> {
  const { tenant, accounts, currency } = await pickAccounts(tenantId);
  const settings = planningOf(tenant);
  const network = new Map(accounts.map((a) => [String(a._id), a.network as LiveNetwork]));
  const day = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const [own, products, campaigns] = await Promise.all([
    ownRates(tenantId, settings, now),
    Product.find({ tenantId }).sort({ name: 1 }).lean(),
    accounts.length ? recentCampaigns(tenantId, accounts.map((a) => a._id), day) : Promise.resolve([]),
  ]);
  return {
    settings, own, currency,
    products: products.map(toProductDto),
    campaigns: campaigns.map((c) => ({ id: c._id.c, name: c.name || 'Unnamed campaign', network: network.get(String(c._id.a)) ?? 'meta' })),
  };
}

/**
 * The rates plans and the report use. Own data only when there is enough of it; a missing own step falls back to the typed one.
 * The source says which was used, so every number can be labelled.
 */
export function usedRates(settings: PlanningSettings, own: OwnRates | null): { used: FunnelRates; source: RateSource } {
  if (settings.rateSource === 'estimate') return { used: { ...ESTIMATE_RATES }, source: 'estimate' };
  if (settings.rateSource === 'own' && own?.enough) {
    return { used: Object.fromEntries(RATE_STEPS.map((r) => [r.id, own.rates[r.id] || settings.rates[r.id]])) as unknown as FunnelRates, source: 'own' };
  }
  return { used: { ...settings.rates }, source: 'typed' };
}
