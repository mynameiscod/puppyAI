import { guessStep, reached, REASON_GROUPS, type FunnelStep, type LeakGroup, type LeaksDto, type LeakStep, type ReasonGroup, type SpeedBucket } from '@puppy/shared';
import { AdMetric, Crm, CrmLead, Metric, type Id } from '../models';
import { campaignKey, reasonGroups, reasonOf, stageSteps } from './crm';
import { money, pickAccounts, ratio } from './dashboard';
import { addDays, todayIn } from './dates';
import { planningOf } from './planning';

/** Below this many leads entering a step, its rate says too little to call it the weakest. */
const MIN_STEP = 20;
/** An open lead in one stage for longer than this is stuck. */
const STUCK_DAYS = 7;
/** A campaign needs this many lost leads before its reasons are shown. */
const MIN_LOST = 10;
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

  // Leads still in the CRM's answer: a lead that dropped out of it is no longer read, so its stage time would go stale.
  const fresh = crm.lastSyncAt ? new Date(crm.lastSyncAt.getTime() - 3_600_000) : null;
  const [steps, campaigns, adIds, firstSpend, leads, watched, groupOf] = await Promise.all([
    stageSteps(tenantId),
    Metric.aggregate<{ _id: string; name: string; s: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: from, $lte: to } } },
      { $sort: { date: 1 } },
      { $group: { _id: '$campaignId', name: { $last: '$campaignName' }, s: { $sum: '$spendMicros' } } },
    ]),
    AdMetric.distinct('adId', { tenantId, accountId: { $in: ids } }) as Promise<string[]>,
    Metric.findOne({ tenantId, accountId: { $in: ids } }).sort({ date: 1 }).select('date').lean(),
    CrmLead.find({ tenantId, created: { $gte: from < recentFrom ? from : recentFrom } })
      .select('created source campaign campaignKey campaignId adId stage createdAt firstCallAt counselor lostReason stagesSeen').lean(),
    fresh ? CrmLead.find({ tenantId, stageAt: { $ne: null }, syncedAt: { $gte: fresh } }).select('stage stageAt counselor').lean() : Promise.resolve([]),
    reasonGroups(tenantId),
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
  const reasons = new Map<string, number>(), groups = new Map<ReasonGroup, number>();
  const campLost = new Map<string, { lost: number; without: number } & Record<ReasonGroup, number>>();
  const counselorLost = new Map<string, { lost: number; without: number }>();
  const stoppedAt = { notSpoke: 0, spoke: 0, demo: 0, unknown: 0 };
  let withoutReason = 0, timed = 0, anyCounselor = false;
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
    if (step === 'lost') {
      const r = reasonOf(l.lostReason, l.stage, step), g = r ? groupOf(r) : null;
      if (r) { reasons.set(r, (reasons.get(r) ?? 0) + 1); groups.set(g!, (groups.get(g!) ?? 0) + 1); } else withoutReason++;
      const where = campaign || own || 'No campaign';
      const c = campLost.get(where) ?? { lost: 0, without: 0, wrongPeople: 0, noReach: 0, saidNo: 0, other: 0 };
      c.lost++; if (g) c[g]++; else c.without++;
      campLost.set(where, c);
      if (who) { const k = counselorLost.get(who) ?? { lost: 0, without: 0 }; k.lost++; if (!r) k.without++; counselorLost.set(who, k); }
      // How far it had got: the furthest stage Puppy saw it in before it was lost.
      const before = (l.stagesSeen ?? []).map(stepOf).filter((s) => s !== 'lost');
      if (!before.length) stoppedAt.unknown++;
      else if (before.some((s) => reached(s, 'demo_booked'))) stoppedAt.demo++;
      else if (before.some((s) => reached(s, 'connected'))) stoppedAt.spoke++;
      else stoppedAt.notSpoke++;
    }
  }

  // Open leads sitting in one stage too long. The stage time is the CRM's own, or the first read that saw the stage.
  const cutoff = now.getTime() - STUCK_DAYS * 86_400_000;
  const stuckSteps = { notReached: 0, spoke: 0, demo: 0 };
  const stuckBy = new Map<string, { notReached: number; spoke: number; demo: number }>();
  let since: Date | null = null;
  for (const w of watched) {
    if (!w.stageAt) continue;
    if (!since || w.stageAt < since) since = w.stageAt;
    const step = stepOf(w.stage ?? '');
    if (step === 'lost' || reached(step, 'reserved') || w.stageAt.getTime() > cutoff) continue;
    const at = reached(step, 'demo_booked') ? 'demo' : reached(step, 'connected') ? 'spoke' : 'notReached';
    stuckSteps[at]++;
    const who = (w.counselor ?? '').trim();
    if (who) { const k = stuckBy.get(who) ?? { notReached: 0, spoke: 0, demo: 0 }; k[at]++; stuckBy.set(who, k); }
  }
  const stuckTotal = stuckSteps.notReached + stuckSteps.spoke + stuckSteps.demo;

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
    lostReasons: reasons.size ? {
      reasons: [...reasons].map(([name, n]) => ({ name, leads: n, group: groupOf(name) })).sort((a, b) => b.leads - a.leads).slice(0, 15),
      groups: REASON_GROUPS.map((g) => ({ id: g.id, leads: groups.get(g.id) ?? 0 })),
      without: withoutReason, stoppedAt,
      campaigns: [...campLost].filter(([, c]) => c.lost >= MIN_LOST).map(([name, c]) => ({ name, ...c })).sort((a, b) => b.lost - a.lost).slice(0, 12),
      counselors: [...counselorLost].map(([name, c]) => ({ name, ...c })).sort((a, b) => b.lost - a.lost).slice(0, 20),
    } : null,
    stuck: {
      since: since ? since.toISOString() : null, fromCrm: !!(crm.mapping as { stageAt?: string } | null)?.stageAt, days: STUCK_DAYS, total: stuckTotal,
      steps: (['spoke', 'demo', 'notReached'] as const).map((id) => ({ id, leads: stuckSteps[id] })),
      counselors: [...stuckBy].map(([name, k]) => ({ name, ...k })).sort((a, b) => (b.notReached + b.spoke + b.demo) - (a.notReached + a.spoke + a.demo)).slice(0, 15),
    },
  };
}
