import { type ChannelStats, type PlanChannel, type PlanContext, type PlanDto, type PlanInput, type PlanResult } from '@puppy/shared';
import { Account, CompetitorAd, Metric, Product, type Id } from '../models';
import { toCrmDto } from './crm';
import { money, pickAccounts } from './dashboard';
import { addDays, todayIn } from './dates';
import { settingsOf } from './performance';
import { ownRates, planningOf, toProductDto } from './planning';

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : null;
};

/** Everything a plan is worked out from, read fresh each time. */
export async function buildPlanContext(tenantId: Id, now = new Date()): Promise<PlanContext> {
  const { tenant, accounts, currency } = await pickAccounts(tenantId);
  const planning = planningOf(tenant), perf = settingsOf(tenant);
  const today = todayIn(tenant?.timezone ?? 'Asia/Kolkata', now);
  const day = addDays(today, -1);
  const networkOf = new Map(accounts.map((a) => [String(a._id), a.network as PlanChannel]));

  const [byMonth, real, own, products, crm, comps] = await Promise.all([
    accounts.length ? Metric.aggregate<{ _id: { a: Id; m: string }; s: number; r: number }>([
      { $match: { tenantId, accountId: { $in: accounts.map((a) => a._id) }, date: { $gte: addDays(day, -89), $lte: day } } },
      { $group: { _id: { a: '$accountId', m: { $substrBytes: ['$date', 0, 7] } }, s: { $sum: '$spendMicros' }, r: { $sum: '$results' } } },
    ]) : Promise.resolve([]),
    Account.distinct('network', { tenantId }),
    ownRates(tenantId, planning, now),
    Product.find({ tenantId }).sort({ name: 1 }).lean(),
    toCrmDto(tenantId),
    CompetitorAd.find({ tenantId, source: 'meta', startDate: { $ne: null } }).select('startDate endDate active lastSeenAt advertiser').lean(),
  ]);

  const channels: ChannelStats[] = (['meta', 'google'] as PlanChannel[]).map((network) => {
    const months = new Map<string, { s: number; r: number }>();
    for (const row of byMonth) {
      if (networkOf.get(String(row._id.a)) !== network) continue;
      const m = months.get(row._id.m) ?? { s: 0, r: 0 };
      m.s += money(row.s); m.r += row.r;
      months.set(row._id.m, m);
    }
    const spend = [...months.values()].reduce((t, m) => t + m.s, 0), leads = [...months.values()].reduce((t, m) => t + m.r, 0);
    const cpls = [...months.values()].filter((m) => m.r >= 30).map((m) => m.s / m.r);
    return {
      network, connected: (real as string[]).includes(network), spend: Math.round(spend), leads,
      cpl: leads ? spend / leads : null, bestCpl: cpls.length > 1 ? Math.min(...cpls) : null, worstCpl: cpls.length > 1 ? Math.max(...cpls) : null,
    };
  });

  // Competitor ads that kept running two weeks or more are the ones that worked; how long they lasted says how often to refresh.
  const runDays = comps.map((c) => {
    const end = c.active ? c.lastSeenAt : c.endDate;
    return end && c.startDate ? Math.round((end.getTime() - c.startDate.getTime()) / 864e5) : 0;
  });
  const long = runDays.filter((d) => d >= 14);
  const active = comps.filter((c) => c.active);
  const advertisers = new Set(active.map((c) => c.advertiser).filter(Boolean)).size;

  return {
    currency, today, planning, own,
    products: products.map(toProductDto),
    channels,
    crm: { connected: !!crm.provider, matchedShare: crm.provider && crm.leads ? crm.matched / crm.leads : null },
    competitors: { longRunDays: long.length >= 5 ? median(long) : null, activePerAdvertiser: advertisers ? Math.round((active.length / advertisers) * 10) / 10 : null, sample: long.length },
    monthlyBudget: perf.monthlyBudget, minSpend: perf.minSpend,
  };
}

export const toPlanDto = (p: { _id: unknown; input: unknown; result: unknown; ticked?: string[] | null; createdBy?: string | null; createdAt?: Date; updatedAt?: Date }): PlanDto => ({
  id: String(p._id), input: p.input as PlanInput, result: p.result as PlanResult, ticked: p.ticked ?? [],
  createdBy: p.createdBy ?? '', createdAt: p.createdAt?.toISOString() ?? '', updatedAt: p.updatedAt?.toISOString() ?? '',
});
