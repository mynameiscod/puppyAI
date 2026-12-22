import type { LiveNetwork } from '@puppy/shared';
import {
  RATE_STEPS, reached, guessStep,
  type AdBasis, type FunnelRates, type FunnelStep, type ReportAd, type IssueOwner, type ReportAccount, type ReportCampaign, type ReportDto, type ReportIssue, type ReportStep, type ReportStepId, type Verdict,
} from '@puppy/shared';
import { AdMetric, Crm, CrmLead, IssueNote, Metric, Product, type Id } from '../models';
import { campaignKey, stageSteps } from './crm';
import { isRunning, money, pickAccounts, ratio } from './dashboard';
import { addDays, todayIn } from './dates';
import { buildBrief, formatMoney, settingsOf } from './performance';
import { ownRates, planningOf, usedRates } from './planning';

/** The playbook's next experiment for each weak step. */
const FIX: Record<ReportStepId, string> = {
  intake: 'Many ad leads never reach the CRM. Check the lead form\'s link to the CRM, duplicates, and that the CRM keeps the campaign name.',
  qualified: 'Few leads are serious. Say the prerequisites, fee range and schedule in the ad and the form, so the wrong people do not apply.',
  demoBooked: 'Serious leads are not booking demos. Offer two fixed demo slots on the first call and book one before hanging up.',
  demoAttended: 'Booked leads miss the demo. Confirm the slot, and send reminders the day before and an hour before.',
  joined: 'People come to the demo but do not join. Review the demo and the counselling with the trainers, and ask those who did not join why.',
};
const STEP_LABEL: Record<ReportStepId, string> = {
  intake: 'Ad leads reaching the CRM', qualified: 'Lead to qualified', demoBooked: 'Qualified to demo booked', demoAttended: 'Demo booked to attended', joined: 'Demo attended to joined',
};
const ROLE: Record<ReportStepId, IssueOwner> = { intake: 'Engineering', qualified: 'Performance marketer', demoBooked: 'Counselors', demoAttended: 'Counselors', joined: 'Sales manager' };

interface Counts { leads: number; connected: number; qualified: number; demoBooked: number; demoAttended: number; joined: number; fees: number }
const empty = (): Counts => ({ leads: 0, connected: 0, qualified: 0, demoBooked: 0, demoAttended: 0, joined: 0, fees: 0 });
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

/** Each step's rate against the expected one; the weakest is the one furthest under it, with enough leads to say so. */
function stepsOf(c: Counts, platformLeads: number, rates: FunnelRates, withIntake: boolean): ReportStep[] {
  const raw: [ReportStepId, number, number, number | null][] = [
    ['qualified', c.leads, c.qualified, rates.qualified], ['demoBooked', c.qualified, c.demoBooked, rates.demoBooked],
    ['demoAttended', c.demoBooked, c.demoAttended, rates.demoAttended], ['joined', c.demoAttended, c.joined, rates.joined],
  ];
  // Ad networks count a lead once per form; the CRM may merge duplicates. Under 70% reaching it is a leak, not tidying.
  if (withIntake && platformLeads > 0) raw.unshift(['intake', platformLeads, c.leads, 70]);
  const steps = raw.map(([id, from, to, target]): ReportStep => ({ id, label: STEP_LABEL[id], from, to, rate: pct(to, from), target, weakest: false, fix: FIX[id] }));
  let worst: ReportStep | null = null, worstScore = 1;
  for (const s of steps) {
    if (s.from < 5 || s.rate === null || !s.target) continue;
    const score = s.rate / s.target;
    if (score < worstScore) { worst = s; worstScore = score; }
  }
  if (worst) worst.weakest = true;
  return steps;
}

interface AdCounts { leads: number; connected: number; demo: number; joined: number }
function countAd(map: Map<string, AdCounts>, key: string, step: FunnelStep) {
  const c = map.get(key) ?? { leads: 0, connected: 0, demo: 0, joined: 0 };
  c.leads++;
  if (reached(step, 'connected')) c.connected++;
  if (reached(step, 'demo_booked')) c.demo++;
  if (step === 'won') c.joined++;
  map.set(key, c);
}

const BASIS: Record<AdBasis, { pick: (c: AdCounts) => number; one: string; many: string }> = {
  admission: { pick: (c) => c.joined, one: 'admission', many: 'admissions' },
  demo: { pick: (c) => c.demo, one: 'demo', many: 'demos' },
  connected: { pick: (c) => c.connected, one: 'lead spoken to', many: 'leads spoken to' },
};

/**
 * Each ad against the average of all ads, on the deepest step with enough leads to compare:
 * admissions once there are 10, then demos once there are 20, otherwise leads someone spoke to.
 */
function judgeAds(
  byAd: { _id: { a: Id; ad: string }; name: string; campaign: string; s: number; r: number }[],
  counts: Map<string, AdCounts>, lastWeek: Map<string, { s: number; status: string }>,
  accountOf: Map<string, { name?: string | null; network: string }>, withCrm: boolean, f: (n: number) => string,
): { rows: ReportAd[]; basis: AdBasis; average: number | null } {
  const zero: AdCounts = { leads: 0, connected: 0, demo: 0, joined: 0 };
  const list = byAd.map((a) => ({ a, key: `${a._id.a}:${a._id.ad}`, spend: money(a.s), c: counts.get(`${a._id.a}:${a._id.ad}`) ?? zero }))
    .filter((x) => x.spend > 0).sort((x, y) => y.spend - x.spend);
  const total = (pick: (c: AdCounts) => number) => list.reduce((t, x) => t + pick(x.c), 0);
  const basis: AdBasis = total((c) => c.joined) >= 10 ? 'admission' : total((c) => c.demo) >= 20 ? 'demo' : 'connected';
  const { pick, one, many } = BASIS[basis];
  const counted = list.filter((x) => pick(x.c) > 0);
  // Share of ad-network leads that reach the CRM with an ad ID, across all ads: an ad far under it is leaking leads.
  const reach = ratio(total((c) => c.leads), list.reduce((t, x) => t + x.a.r, 0)) ?? 0;
  const average = ratio(counted.reduce((t, x) => t + x.spend, 0), counted.reduce((t, x) => t + pick(x.c), 0));

  const rows = list.map(({ a, key, spend, c }): ReportAd => {
    const account = accountOf.get(String(a._id.a))!, w = lastWeek.get(a._id.ad);
    const n = pick(c), cost = ratio(spend, n);
    let verdict: ReportAd['verdict'] = 'wait', reason: string, why: ReportAd['why'] = 'few';
    if (!withCrm) reason = 'Connect your CRM to see what its leads became.';
    else if (a.r >= 10 && c.leads < a.r * reach * 0.5) { verdict = 'fix'; why = 'leak'; reason = `${a.r} leads in the ad network but only ${c.leads} in the CRM carry this ad's ID.`; }
    else if (n >= 3 && cost !== null && average) {
      const r = cost / average;
      verdict = r <= 0.8 ? 'increase' : r <= 1 ? 'keep' : r <= 1.5 ? 'fix' : 'cut';
      why = r <= 1 ? 'cheap' : 'costly';
      reason = `${f(cost)} per ${one} (${n}), against ${f(average)} across your ads.`;
    } else if (n === 0 && average && spend >= average * 2) { verdict = 'cut'; why = 'none'; reason = `${f(spend)} spent and no ${many}.`; }
    else reason = n ? `Only ${n} ${n === 1 ? one : many} so far: too few to judge.` : `No ${many} yet: too few leads to judge.`;
    return {
      key, name: (a.name || 'Unnamed ad').trim(), campaign: (a.campaign ?? '').trim(), network: account.network as LiveNetwork,
      running: !!w && w.s > 0 && isRunning(w.status), spend, platformLeads: a.r, crm: { ...c },
      costPerLead: ratio(spend, a.r), costPerConnected: ratio(spend, c.connected), costPerDemo: ratio(spend, c.demo), costPerAdmission: ratio(spend, c.joined),
      verdict, reason, why,
    };
  });
  return { rows, basis, average };
}

export async function buildReport(tenantId: Id, now = new Date()): Promise<ReportDto | null> {
  const { tenant, allAccounts, accounts, currency } = await pickAccounts(tenantId);
  if (!allAccounts.length) return null;
  const perf = settingsOf(tenant), plan = planningOf(tenant);
  const f = (n: number) => formatMoney(n, currency);
  const day = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const to = addDays(day, -plan.lagDays), from = addDays(to, -89);
  const ids = accounts.map((a) => a._id);
  const accountOf = new Map(accounts.map((a) => [String(a._id), a]));

  const firstDay = (rows: { _id: Id; d: string }[]) => new Map(rows.map((x) => [String(x._id), x.d]));
  const [byCampaign, lastWeek, crm, products, own, brief, notes, byAd, adsLastWeek, campFirst, adFirst] = await Promise.all([
    Metric.aggregate<{ _id: { a: Id; c: string }; name: string; s: number; r: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: from, $lte: to } } },
      { $sort: { date: 1 } },
      { $group: { _id: { a: '$accountId', c: '$campaignId' }, name: { $last: '$campaignName' }, s: { $sum: '$spendMicros' }, r: { $sum: '$results' } } },
    ]),
    Metric.aggregate<{ _id: { a: Id; c: string }; s: number; status: string }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -6), $lte: day } } },
      { $sort: { date: 1 } },
      { $group: { _id: { a: '$accountId', c: '$campaignId' }, s: { $sum: '$spendMicros' }, status: { $last: '$campaignStatus' } } },
    ]),
    Crm.findOne({ tenantId }),
    Product.find({ tenantId }).lean(),
    ownRates(tenantId, plan, now),
    buildBrief(tenantId, now),
    IssueNote.find({ tenantId }).lean(),
    AdMetric.aggregate<{ _id: { a: Id; ad: string }; name: string; campaign: string; s: number; r: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: from, $lte: to } } },
      { $sort: { date: 1 } },
      { $group: { _id: { a: '$accountId', ad: '$adId' }, name: { $last: '$adName' }, campaign: { $last: '$campaignName' }, s: { $sum: '$spendMicros' }, r: { $sum: '$results' } } },
    ]),
    AdMetric.aggregate<{ _id: string; s: number; status: string }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -6), $lte: day } } },
      { $sort: { date: 1 } },
      { $group: { _id: '$adId', s: { $sum: '$spendMicros' }, status: { $last: '$adStatus' } } },
    ]),
    // The first day Puppy has spend for each account: a lead from before it would be credited without its cost.
    Metric.aggregate<{ _id: Id; d: string }>([{ $match: { tenantId, accountId: { $in: ids } } }, { $group: { _id: '$accountId', d: { $min: '$date' } } }]).then(firstDay),
    AdMetric.aggregate<{ _id: Id; d: string }>([{ $match: { tenantId, accountId: { $in: ids } } }, { $group: { _id: '$accountId', d: { $min: '$date' } } }]).then(firstDay),
  ]);
  const earliest = (m: Map<string, string>) => [...m.values()].sort()[0] ?? from;
  const judgedFrom = earliest(campFirst) > from ? earliest(campFirst) : from;
  const adFrom = earliest(adFirst) > from ? earliest(adFirst) : from;
  const counts_ = (first: Map<string, string>, key: string, created: string) => created >= (first.get(key.slice(0, key.indexOf(':'))) ?? from);
  const rates = usedRates(plan, own);
  const recent = new Map(lastWeek.map((w) => [`${w._id.a}:${w._id.c}`, w]));
  const productOf = new Map<string, { name: string; affordable: number }>();
  for (const p of products) for (const c of p.campaigns ?? []) if (c.id && !productOf.has(c.id)) productOf.set(c.id, { name: p.name, affordable: p.fee - (p.deliveryCost ?? 0) - (p.otherCost ?? 0) - (p.profitWanted ?? 0) });

  // CRM leads old enough to judge, matched to campaigns by ID first, then by name.
  const counts = new Map<string, Counts>();
  const adCounts = new Map<string, AdCounts>();
  let unmatched = 0, adLeads = 0, withoutAd = 0;
  if (crm) {
    const steps = await stageSteps(tenantId);
    const adKey = new Map(byAd.map((a) => [a._id.ad, `${a._id.a}:${a._id.ad}`]));
    const keyed = new Map<string, string>(), byId = new Map<string, string>();
    for (const c of byCampaign) {
      const k = `${c._id.a}:${c._id.c}`;
      byId.set(c._id.c, byId.get(c._id.c) ?? k);
      const name = campaignKey(c.name ?? '');
      if (name && !keyed.has(name)) keyed.set(name, k);
    }
    const leads = await CrmLead.find({ tenantId, created: { $gte: from, $lte: to } }).select('created campaignKey campaignId adId stage fee').lean();
    for (const l of leads) {
      const step = steps.get(l.stage ?? '') ?? guessStep(l.stage ?? '');
      const ak = l.adId ? adKey.get(l.adId) : undefined;
      if (l.created >= adFrom) {
        if (!ak) { withoutAd++; adLeads++; } else if (counts_(adFirst, ak, l.created)) { countAd(adCounts, ak, step); adLeads++; }
      }
      if (l.created < judgedFrom) continue;
      const k = (l.campaignId && byId.get(l.campaignId)) || (l.campaignKey && keyed.get(l.campaignKey));
      if (!k) { unmatched++; continue; }
      if (!counts_(campFirst, k, l.created)) continue;
      const c = counts.get(k) ?? empty();
      c.leads++;
      if (reached(step, 'connected')) c.connected++;
      if (reached(step, 'qualified')) c.qualified++;
      if (reached(step, 'demo_booked')) c.demoBooked++;
      if (reached(step, 'demo_attended')) c.demoAttended++;
      if (step === 'won') c.joined++;
      c.fees += l.fee ?? 0;
      counts.set(k, c);
    }
  }

  const q2j = (rates.used.demoBooked * rates.used.demoAttended * rates.used.joined) / 1e6;
  const rows = byCampaign.map((c) => {
    const key = `${c._id.a}:${c._id.c}`, account = accountOf.get(String(c._id.a))!;
    const spend = money(c.s), w = recent.get(key);
    const k = counts.get(key) ?? empty();
    return { key, c, account, spend, k, dailySpend: w ? Math.round(money(w.s) / 7) : 0, running: w ? isRunning(w.status) : false, product: productOf.get(c._id.c) ?? null };
  }).filter((r) => r.spend > 0).sort((a, b) => b.spend - a.spend);

  // Without a product, a campaign is measured against the client's own average across judged campaigns.
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((t, r) => t + pick(r), 0);
  const avgAdmission = ratio(sum((r) => (r.k.joined ? r.spend : 0)), sum((r) => r.k.joined));
  const avgQualified = ratio(sum((r) => (r.k.qualified ? r.spend : 0)), sum((r) => r.k.qualified));
  const roomLeft = perf.monthlyBudget != null && brief ? perf.monthlyBudget - brief.month.projected : null;
  const step = plan.budgetStep / 100;

  const campaigns: ReportCampaign[] = rows.map(({ key, c, account, spend, k, dailySpend, running, product }) => {
    const platformLeads = c.r;
    const cpq = ratio(spend, k.qualified), cpa = ratio(spend, k.joined);
    let verdict: Verdict = 'wait', reason = '', target: ReportCampaign['target'] = null;
    const weak = stepsOf(k, platformLeads, rates.used, !!crm).find((s) => s.weakest);
    if (!crm) {
      reason = 'Connect your CRM: without it Puppy cannot tell which leads became admissions.';
    } else if (k.joined >= 3 && ((product?.affordable ?? 0) > 0 || avgAdmission)) {
      // Enough admissions to judge on money: that wins over any other sign.
      target = product && product.affordable > 0 ? { value: product.affordable, basis: 'admission', from: 'product' } : { value: avgAdmission!, basis: 'admission', from: 'average' };
      reason = `${f(cpa!)} per admission (${k.joined} joined) against ${target.from === 'product' ? `the ${f(target.value)} ${product!.name} allows` : `your average of ${f(target.value)}`}.`;
    } else if (platformLeads >= 10 && k.leads < platformLeads * 0.3) {
      // Most of its leads never reached the CRM, so its CRM numbers cannot be trusted.
      verdict = 'fix';
      reason = `${platformLeads} leads in the ad network but only ${k.leads} in the CRM from this campaign.`;
    } else if (k.qualified >= 5) {
      const value = product && product.affordable > 0 ? product.affordable * q2j : avgQualified;
      if (value) {
        target = { value, basis: 'qualified', from: product && product.affordable > 0 ? 'product' : 'average' };
        reason = `${f(cpq!)} per qualified lead (${k.qualified} qualified, ${k.joined} joined) against ${target.from === 'product' ? `about ${f(value)}, what ${product!.name} allows at your rates` : `your average of ${f(value)}`}.`;
      }
    } else if (k.leads >= 20 && k.qualified === 0) {
      verdict = 'fix';
      reason = `None of its ${k.leads} CRM leads became qualified.`;
    }
    if (!target && verdict === 'wait' && !reason) reason = `Only ${k.leads} CRM lead${k.leads === 1 ? '' : 's'} old enough to judge, ${k.qualified} qualified.`;
    if (target) {
      const cost = target.basis === 'admission' ? cpa! : cpq!;
      const r = cost / target.value;
      verdict = r <= 0.8 ? 'increase' : r <= 1 ? 'keep' : r <= 1.5 ? 'fix' : 'cut';
    }

    let suggestion = '', newDaily: number | null = null;
    if (verdict === 'increase') {
      newDaily = Math.round(dailySpend * (1 + step));
      const extra = (newDaily - dailySpend) * (brief?.month.daysLeft ?? 30);
      if (!running) { newDaily = null; suggestion = 'It is not running now. Turn it on again before putting money elsewhere.'; }
      else if (roomLeft !== null && extra > roomLeft) { newDaily = null; suggestion = `No room under your ${f(perf.monthlyBudget!)} monthly ceiling: move money here from campaigns marked Cut.`; }
      else suggestion = `Raise from about ${f(dailySpend)} to ${f(newDaily)} a day (+${plan.budgetStep}%), then judge again after ${plan.lagDays} days.`;
    } else if (verdict === 'keep') suggestion = running ? `Keep about ${f(dailySpend)} a day.` : 'It is not running now.';
    else if (verdict === 'cut') {
      if (running && dailySpend > 0) { newDaily = Math.round(dailySpend / 2); suggestion = `Halve to about ${f(newDaily)} a day, or pause it. That frees about ${f(dailySpend - newDaily)} a day.`; }
      else suggestion = 'It is not running now. Do not turn it on again as it is.';
    } else if (verdict === 'fix') suggestion = weak?.fix ?? FIX.qualified;
    else suggestion = crm ? 'Puppy judges again every day as leads get older.' : 'Connect your CRM under Performance settings.';

    return {
      key, name: c.name || 'Unnamed campaign', network: account.network as LiveNetwork, account: account.name ?? '', running,
      spend, platformLeads, dailySpend,
      crm: { leads: k.leads, connected: k.connected, qualified: k.qualified, demoBooked: k.demoBooked, demoAttended: k.demoAttended, joined: k.joined, fees: k.fees },
      costPerLead: ratio(spend, platformLeads), costPerQualified: cpq, costPerAdmission: cpa,
      product: product?.name ?? null, target, verdict, reason, suggestion, newDaily,
    };
  });

  const total = campaigns.reduce((t, c) => ({ leads: t.leads + c.crm.leads, connected: t.connected + c.crm.connected, qualified: t.qualified + c.crm.qualified, demoBooked: t.demoBooked + c.crm.demoBooked, demoAttended: t.demoAttended + c.crm.demoAttended, joined: t.joined + c.crm.joined, fees: t.fees + c.crm.fees }), empty());
  const spend = campaigns.reduce((t, c) => t + c.spend, 0), platformLeads = campaigns.reduce((t, c) => t + c.platformLeads, 0);
  // The whole funnel is measured against the client's targets, not its own average: comparing data with itself shows nothing.
  const targets = plan.rateSource === 'estimate' ? rates.used : plan.rates;
  const steps = crm ? stepsOf(total, platformLeads, targets, true) : [];

  const ads = judgeAds(byAd, adCounts, new Map(adsLastWeek.map((w) => [w._id, w])), accountOf, !!crm, f);

  const accountsOut: ReportAccount[] = accounts.map((a) => {
    const mine = campaigns.filter((c) => c.key.startsWith(`${a._id}:`));
    const s = mine.reduce((t, c) => t + c.spend, 0), pl = mine.reduce((t, c) => t + c.platformLeads, 0), joined = mine.reduce((t, c) => t + c.crm.joined, 0);
    return {
      id: String(a._id), name: a.name ?? '', network: a.network as LiveNetwork, spend: s, platformLeads: pl, costPerLead: ratio(s, pl),
      leads: mine.reduce((t, c) => t + c.crm.leads, 0), qualified: mine.reduce((t, c) => t + c.crm.qualified, 0), joined, costPerAdmission: ratio(s, joined),
    };
  }).filter((a) => a.spend > 0);

  // The issues worth a founder's attention, biggest money first.
  const found: (Omit<ReportIssue, 'owner' | 'due' | 'done'> & { score: number })[] = [];
  if (!crm) found.push({ key: 'no-crm', score: spend * 2, role: 'Founder', title: 'Connect your CRM', detail: `${f(spend)} was spent in these days, but Puppy cannot see which leads joined.`, action: 'Under Performance settings, connect your CRM by web address or upload a CSV file. Then Puppy can tell which ads bring students who join.' });
  const cut = campaigns.filter((c) => c.verdict === 'cut');
  if (cut.length) found.push({ key: 'cut', score: cut.reduce((t, c) => t + c.spend, 0), role: 'Performance marketer', title: `${cut.length} campaign${cut.length === 1 ? '' : 's'} cost far more than you can afford`, detail: `${cut.map((c) => c.name).slice(0, 3).join(', ')}: ${f(cut.reduce((t, c) => t + c.spend, 0))} in these days.`, action: 'Halve or pause them and move the money to campaigns marked Increase.' });
  const weakest = steps.find((s) => s.weakest);
  if (weakest) found.push({ key: `step:${weakest.id}`, score: spend * (1 - (weakest.rate ?? 0) / (weakest.target ?? 1)), role: ROLE[weakest.id], title: `Weakest step: ${weakest.label}`, detail: `${weakest.rate}% against your target of ${weakest.target}% (${weakest.to} of ${weakest.from}).`, action: weakest.fix });
  if (crm && total.joined === 0 && total.qualified > 0) found.push({ key: 'no-admissions', score: spend * 1.5, role: 'Sales manager', title: 'No one from these ads has joined yet', detail: `${total.qualified} serious leads and ${total.demoAttended} who came to a demo, from ${f(spend)} of ads.`, action: 'Check that your CRM marks students who join, then ask those who came to a demo why they did not join.' });
  if (crm && !products.length) found.push({ key: 'no-products', score: spend * 0.1, role: 'Founder', title: 'Add your courses and their fees', detail: 'Without them, ads are only compared with each other, not with what one student can cost you.', action: 'Under Performance settings, add each course with its fee and costs, and pick its campaigns.' });
  if (crm && unmatched > total.leads && unmatched > 20) found.push({ key: 'unmatched', score: spend * 0.2, role: 'Engineering', title: 'Most CRM leads cannot be traced to an ad', detail: `${unmatched} CRM leads in these days match no ad campaign, against ${total.leads} that do.`, action: 'Ask whoever runs your CRM to keep the ad campaign name or ID on every lead that comes from ads.' });
  const noteOf = new Map(notes.map((n) => [n.key, n]));
  const issues = found.sort((a, b) => b.score - a.score).slice(0, 3).map(({ score: _s, ...i }): ReportIssue => {
    const n = noteOf.get(i.key);
    return { ...i, owner: n?.owner ?? '', due: n?.due ?? null, done: n?.done ?? false };
  });

  return {
    currency, day, from: judgedFrom, to, lagDays: plan.lagDays, crmConnected: !!crm, rates,
    campaigns, ads: { ...ads, withoutAd, leads: adLeads, from: adFrom }, funnel: { spend, platformLeads, fees: total.fees, steps, targetSource: plan.rateSource === 'estimate' ? 'estimate' : 'typed' }, accounts: accountsOut, issues,
    month: { budget: perf.monthlyBudget, projected: brief?.month.projected ?? 0 }, budgetStep: plan.budgetStep,
  };
}
