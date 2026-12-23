import { guessStep, reached, type FunnelStep, type LeakGroup, type LeaksDto, type LeakStep, type SpeedBucket } from '@puppy/shared';
import { AdMetric, Crm, CrmLead, Metric, type Id } from '../models';
import { campaignKey, stageSteps } from './crm';
import { money, pickAccounts, ratio } from './dashboard';
import { addDays, todayIn } from './dates';
import { planningOf } from './planning';

/** Below this many leads entering a step, its rate says too little to call it the weakest. */
const MIN_STEP = 20;
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};

interface Tally { leads: number; spoke: number; demo: number; joined: number }
const tally = (): Tally => ({ leads: 0, spoke: 0, demo: 0, joined: 0 });
function add(t: Tally, step: FunnelStep) {
  t.leads++;
  if (reached(step, 'connected')) t.spoke++;
  if (reached(step, 'demo_booked')) t.demo++;
  if (reached(step, 'reserved')) t.joined++;
}
const group = (map: Map<string, Tally>, key: string) => { const t = map.get(key) ?? tally(); map.set(key, t); return t; };

/** Minutes from the lead coming in to its first call. Null when either time is unknown or the call is clearly before the lead. */
function minutesToCall(createdAt: Date | null | undefined, firstCallAt: Date | null | undefined): number | null {
  if (!createdAt || !firstCallAt) return null;
  const m = (firstCallAt.getTime() - createdAt.getTime()) / 60_000;
  return m < -5 ? null : Math.max(0, m);
}
const bucketOf = (m: number | null): SpeedBucket => (m === null ? 'never' : m <= 5 ? 'under5' : m <= 60 ? 'under60' : m < 1440 ? 'sameDay' : 'later');

/**
 * Every CRM lead in the judged window, from every source, followed from lead to seat: where they stop, what the ad money
 * spent on the ones that stopped cost, and the speed, counsellor and lost-reason evidence when the CRM shares it.
 */
export async function buildLeaks(tenantId: Id, now = new Date()): Promise<LeaksDto | null> {
  const crm = await Crm.findOne({ tenantId });
  if (!crm) return null;
  const { tenant, accounts, currency } = await pickAccounts(tenantId);
  const plan = planningOf(tenant);
  const day = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const to = addDays(day, -plan.lagDays), from = addDays(to, -89);
  const recentFrom = addDays(day, -29);
  const ids = accounts.map((a) => a._id);

  const [steps, campaigns, adIds, firstSpend, leads] = await Promise.all([
    stageSteps(tenantId),
    Metric.aggregate<{ _id: string; name: string; s: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: from, $lte: to } } },
      { $sort: { date: 1 } },
      { $group: { _id: '$campaignId', name: { $last: '$campaignName' }, s: { $sum: '$spendMicros' } } },
    ]),
    AdMetric.distinct('adId', { tenantId, accountId: { $in: ids } }) as Promise<string[]>,
    Metric.findOne({ tenantId, accountId: { $in: ids } }).sort({ date: 1 }).select('date').lean(),
    CrmLead.find({ tenantId, created: { $gte: from < recentFrom ? from : recentFrom } })
      .select('created source campaign campaignKey campaignId adId stage createdAt firstCallAt counselor lostReason').lean(),
  ]);
  const spendFrom = firstSpend?.date && firstSpend.date > from ? firstSpend.date : from;
  const byId = new Set(campaigns.map((c) => c._id));
  const byName = new Set(campaigns.map((c) => campaignKey(c.name ?? '')).filter(Boolean));
  const ads = new Set(adIds);
  const spend = campaigns.reduce((t, c) => t + money(c.s), 0);
  const stepOf = (stage: string) => steps.get(stage) ?? guessStep(stage);
  const isPaid = (l: (typeof leads)[number]) => (!!l.campaignId && byId.has(l.campaignId)) || (!!l.campaignKey && byName.has(l.campaignKey)) || (!!l.adId && ads.has(l.adId));

  const all = tally(), paid = tally();
  let notReached = 0, lost = 0;
  const sources = new Map<string, Tally>(), sourcePaid = new Map<string, boolean>();
  const camps = new Map<string, Tally>(), campPaid = new Map<string, boolean>();
  let anySource = false;
  const speed = new Map<SpeedBucket, Tally>(), counselors = new Map<string, Tally>(), counselorMinutes = new Map<string, number[]>();
  const reasons = new Map<string, number>();
  let withoutReason = 0, timed = 0, anyCounselor = false, anyReason = false;
  const recentMinutes: number[] = [];
  let recentCalled = 0, recentTimed = 0;

  for (const l of leads) {
    const step = stepOf(l.stage ?? '');
    const minutes = minutesToCall(l.createdAt, l.firstCallAt);
    if (l.createdAt) {
      if (l.created >= recentFrom) { recentTimed++; if (minutes !== null) { recentMinutes.push(minutes); recentCalled++; } }
    }
    if (l.created < from || l.created > to) continue;
    add(all, step);
    if (step === 'lost') lost++; else if (!reached(step, 'connected')) notReached++;
    if (isPaid(l) && l.created >= spendFrom) add(paid, step);

    // With a source field, sources are where leads came from and campaigns are listed apart; without one, the campaign is the source.
    const own = (l.source ?? '').trim(), campaign = (l.campaign ?? '').trim();
    if (own) anySource = true;
    const source = own || campaign || 'No source in the CRM';
    add(group(sources, source), step);
    if (isPaid(l)) sourcePaid.set(source, true);
    if (campaign) { add(group(camps, campaign), step); if (isPaid(l)) campPaid.set(campaign, true); }

    if (l.firstCallAt) timed++;
    if (l.createdAt) add(group(speed, bucketOf(minutes)), step);

    const who = (l.counselor ?? '').trim();
    if (who) {
      anyCounselor = true;
      add(group(counselors, who), step);
      if (minutes !== null) counselorMinutes.set(who, [...(counselorMinutes.get(who) ?? []), minutes]);
    }
    if (l.lostReason) anyReason = true;
    if (step === 'lost') {
      const r = (l.lostReason ?? '').trim();
      if (r) reasons.set(r, (reasons.get(r) ?? 0) + 1); else withoutReason++;
    }
  }

  const perLead = ratio(spend, paid.leads);
  const raw: [LeakStep['id'], string, number, number, number, number][] = [
    ['spoke', 'Lead to spoke to them', all.leads, all.spoke, paid.leads, paid.spoke],
    ['demo', 'Spoke to them to demo', all.spoke, all.demo, paid.spoke, paid.demo],
    ['joined', 'Demo to seat reserved or paid', all.demo, all.joined, paid.demo, paid.joined],
  ];
  const leakSteps: LeakStep[] = raw.map(([id, label, f, t, pf, pt]) => ({
    id, label, from: f, to: t, rate: pct(t, f), money: perLead === null ? null : Math.round((pf - pt) * perLead), weakest: false,
  }));
  const weakest = leakSteps.filter((s) => s.from >= MIN_STEP && s.rate !== null).sort((a, b) => a.rate! - b.rate!)[0];
  if (weakest) weakest.weakest = true;

  const out = <T extends object>(map: Map<string, Tally>, extra: (name: string) => T) =>
    [...map].map(([name, t]): LeakGroup & T => ({ name, ...t, ...extra(name) })).sort((a, b) => b.leads - a.leads);

  return {
    currency, from, to, lagDays: plan.lagDays,
    journey: { leads: all.leads, notReached, lost, spoke: all.spoke, demo: all.demo, joined: all.joined },
    steps: leakSteps,
    money: { spend, paidLeads: paid.leads, perLead, perJoined: ratio(spend, paid.joined), joinedPaid: paid.joined },
    sources: out(sources, (name) => ({ paid: !!sourcePaid.get(name) })).slice(0, 15),
    campaigns: anySource ? out(camps, (name) => ({ paid: !!campPaid.get(name) })).slice(0, 25) : null,
    speed: timed || recentCalled ? {
      recentFrom, median: median(recentMinutes), under5: pct(recentMinutes.filter((m) => m <= 5).length, recentTimed), called: recentCalled,
      buckets: (['under5', 'under60', 'sameDay', 'later', 'never'] as SpeedBucket[]).map((id) => ({ id, name: id, ...(speed.get(id) ?? tally()) })),
    } : null,
    counselors: anyCounselor ? out(counselors, (name) => ({ median: median(counselorMinutes.get(name) ?? []) })).slice(0, 20) : null,
    lostReasons: anyReason ? { reasons: [...reasons].map(([name, n]) => ({ name, leads: n })).sort((a, b) => b.leads - a.leads).slice(0, 10), without: withoutReason } : null,
  };
}
