import type { LiveNetwork } from '@puppy/shared';
import {
  DEFAULT_PERFORMANCE, guessStep, LIVE_NETWORKS, networkName, reached,
  type AlertDto, type AlertKind, type BriefCampaign, type BriefDto, type BriefTotals, type PerformanceSettings,
} from '@puppy/shared';
import { env } from '../env';
import { AdDraft, AdMetric, Alert, Connection, Crm, CrmLead, Metric, Tenant, type Id } from '../models';
import { campaignKey, stageSteps } from './crm';
import { isRunning, money, pickAccounts, ratio } from './dashboard';
import { addDays, todayIn } from './dates';
import { mailReady, sendMail } from './mail';

/** The saved settings, filled in with the defaults for anything new. */
export function settingsOf(tenant: { performance?: unknown } | null): PerformanceSettings {
  const p = (tenant?.performance ?? {}) as Partial<PerformanceSettings>;
  return {
    ...DEFAULT_PERFORMANCE, ...p,
    alerts: { ...DEFAULT_PERFORMANCE.alerts, ...(p.alerts ?? {}) },
    channels: { ...DEFAULT_PERFORMANCE.channels, ...(p.channels ?? {}), whatsapp: false },
  };
}

const totals = (spend: number, leads: number): BriefTotals => ({ spend: money(spend), leads, costPerLead: ratio(money(spend), leads) });
const daysInMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const formatMoney = (n: number, currency: string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Math.round(n));

interface Window { day: string; today: string; from: string; monthStart: string }
function windowFor(timezone: string, now: Date): Window {
  const today = todayIn(timezone, now);
  const day = addDays(today, -1);
  const monthStart = `${today.slice(0, 7)}-01`;
  const from = [addDays(day, -29), monthStart].sort()[0]!;
  return { day, today, from, monthStart };
}

/** Yesterday, the last two weeks, this month and the last 30 days by campaign, with CRM results when connected. */
export async function buildBrief(tenantId: Id, now = new Date()): Promise<BriefDto | null> {
  const { tenant, allAccounts, currency, accounts } = await pickAccounts(tenantId);
  if (!allAccounts.length) return null;
  const settings = settingsOf(tenant);
  const { day, today, from, monthStart } = windowFor(tenant?.timezone ?? 'Asia/Kolkata', now);
  const ids = accounts.map((a) => a._id);
  const network = new Map(accounts.map((a) => [String(a._id), a.network as LiveNetwork]));

  const [byDay, byCampaign] = await Promise.all([
    Metric.aggregate<{ _id: string; s: number; r: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: from, $lte: today } } },
      { $group: { _id: '$date', s: { $sum: '$spendMicros' }, r: { $sum: '$results' } } },
    ]),
    Metric.aggregate<{ _id: { a: Id; c: string }; name: string; status: string; s: number; r: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -29), $lte: day } } },
      { $sort: { date: 1 } },
      { $group: { _id: { a: '$accountId', c: '$campaignId' }, name: { $last: '$campaignName' }, status: { $last: '$campaignStatus' }, s: { $sum: '$spendMicros' }, r: { $sum: '$results' } } },
    ]),
  ]);
  const sum = (a: string, b: string) => byDay.filter((d) => d._id >= a && d._id <= b).reduce((t, d) => ({ s: t.s + d.s, r: t.r + d.r }), { s: 0, r: 0 });
  const y = sum(day, day), w = sum(addDays(day, -6), day), pw = sum(addDays(day, -13), addDays(day, -7));
  const mtd = sum(monthStart, today), mtdDone = sum(monthStart, day);
  const length = daysInMonth(today), dayOfMonth = Number(today.slice(8, 10));
  const done = dayOfMonth - 1;
  // Days already finished set the pace. On the 1st there are none yet, so the last week's pace is used.
  const projected = money(done > 0 ? (mtdDone.s / done) * length : (w.s / 7) * length);

  const campaigns: BriefCampaign[] = byCampaign.filter((c) => c.s > 0 || c.r > 0).map((c) => ({
    key: `${c._id.a}:${c._id.c}`, name: c.name || 'Unnamed campaign', network: network.get(String(c._id.a)) ?? 'meta', running: isRunning(c.status),
    spend: money(c.s), leads: c.r, costPerLead: ratio(money(c.s), c.r), crm: null,
  })).sort((a, b) => b.spend - a.spend);

  let crm: BriefDto['crm'] = null;
  if (await Crm.exists({ tenantId })) {
    const steps = await stageSteps(tenantId);
    const leads = await CrmLead.find({ tenantId, created: { $gte: addDays(day, -29), $lte: day } }).select('campaignKey campaignId stage').lean();
    const ofCampaign = new Map(byCampaign.map((c) => [`${c._id.a}:${c._id.c}`, { key: campaignKey(c.name ?? ''), id: c._id.c }]));
    const used = new Set<number>();
    for (const row of campaigns) {
      const match = ofCampaign.get(row.key)!;
      const counts = { leads: 0, qualified: 0, won: 0, lost: 0 };
      leads.forEach((l, i) => {
        if ((l.campaignId && l.campaignId === match.id) || (l.campaignKey && l.campaignKey === match.key)) {
          used.add(i);
          const step = steps.get(l.stage) ?? guessStep(l.stage);
          counts.leads++;
          if (reached(step, 'qualified')) counts.qualified++;
          if (step === 'won') counts.won++;
          if (step === 'lost') counts.lost++;
        }
      });
      row.crm = { ...counts, costPerQualified: ratio(row.spend, counts.qualified), costPerWon: ratio(row.spend, counts.won) };
    }
    const all = campaigns.reduce((t, c) => ({ spend: t.spend + c.spend, leads: t.leads + c.crm!.leads, qualified: t.qualified + c.crm!.qualified, won: t.won + c.crm!.won }), { spend: 0, leads: 0, qualified: 0, won: 0 });
    crm = { leads: all.leads, qualified: all.qualified, won: all.won, costPerQualified: ratio(all.spend, all.qualified), costPerWon: ratio(all.spend, all.won), unmatched: leads.length - used.size };
  }

  const brief: BriefDto = {
    currency, day,
    yesterday: totals(y.s, y.r), last7: totals(w.s, w.r), previous7: totals(pw.s, pw.r),
    month: { label: `${MONTHS[Number(today.slice(5, 7)) - 1]} ${today.slice(0, 4)}`, spend: money(mtd.s), projected, budget: settings.monthlyBudget, daysLeft: length - dayOfMonth + 1 },
    campaigns, crm, notes: [],
  };
  brief.notes = notesFor(brief, settings);
  return brief;
}

/** Plain sentences on what deserves a look. Step 1 only points; it changes nothing. */
export function notesFor(b: BriefDto, s: PerformanceSettings): string[] {
  const f = (n: number) => formatMoney(n, b.currency);
  const notes: string[] = [];
  const spent = b.campaigns.reduce((t, c) => t + c.spend, 0);
  if (b.crm && spent > 0) {
    if (b.crm.won === 0 && b.crm.leads > 0) notes.push(`None of the ${b.crm.leads} CRM leads from these campaigns in the last 30 days is marked won yet, after ${f(spent)} of spend. Check the lead follow-up, or that the CRM marks wins.`);
    const judged = b.campaigns.filter((c) => c.crm && c.crm.qualified >= 3 && c.spend >= s.minSpend);
    if (judged.length >= 2) {
      const sorted = [...judged].sort((a, z) => a.crm!.costPerQualified! - z.crm!.costPerQualified!);
      const best = sorted[0]!, worst = sorted[sorted.length - 1]!;
      notes.push(`Cheapest serious leads: ${best.name} at ${f(best.crm!.costPerQualified!)} per qualified lead. Dearest: ${worst.name} at ${f(worst.crm!.costPerQualified!)}.`);
    }
  }
  const judged = b.campaigns.filter((c) => c.leads >= 5 && c.spend >= s.minSpend * 3);
  if (judged.length >= 2) {
    const sorted = [...judged].sort((a, z) => a.costPerLead! - z.costPerLead!);
    const best = sorted[0]!, worst = sorted[sorted.length - 1]!;
    if (worst.costPerLead! >= best.costPerLead! * 2) notes.push(`${worst.name} costs ${f(worst.costPerLead!)} per lead, ${Math.round(worst.costPerLead! / best.costPerLead!)} times ${best.name} (${f(best.costPerLead!)}).`);
  }
  const weak = b.campaigns.filter((c) => c.leads < 5 && c.spend >= s.minSpend * 5);
  if (weak.length) notes.push(`${weak.length === 1 ? weak[0]!.name : `${weak.length} campaigns`} spent ${f(weak.reduce((t, c) => t + c.spend, 0))} for ${weak.reduce((t, c) => t + c.leads, 0)} leads in 30 days.`);
  if (b.previous7.spend > 0 && b.last7.spend > 0) {
    const ds = Math.round((b.last7.spend / b.previous7.spend - 1) * 100), dl = b.previous7.leads ? Math.round((b.last7.leads / b.previous7.leads - 1) * 100) : null;
    if (Math.abs(ds) >= 20) notes.push(`Spend in the last 7 days is ${ds > 0 ? 'up' : 'down'} ${Math.abs(ds)}% on the week before${dl == null ? '' : `, and leads are ${dl >= 0 ? 'up' : 'down'} ${Math.abs(dl)}%`}.`);
  }
  if (b.month.budget && b.month.projected > b.month.budget) notes.push(`At this pace the month ends near ${f(b.month.projected)}, above the ${f(b.month.budget)} ceiling.`);
  return notes.slice(0, 5);
}

interface NewAlert { kind: AlertKind; key: string; urgent: boolean; title: string; detail: string; day: string }

/** Runs every hour. Each problem becomes one alert per day, however often the check runs. */
export async function checkAlerts(tenantId: Id, now = new Date()): Promise<NewAlert[]> {
  const { tenant, currency, accounts: all } = await pickAccounts(tenantId);
  const settings = settingsOf(tenant);
  // Made-up demo numbers never raise an alarm.
  const accounts = all.filter((a) => !a.isDemo);
  if (!accounts.length) return [];
  const f = (n: number) => formatMoney(n, currency);
  const { day, today, monthStart } = windowFor(tenant?.timezone ?? 'Asia/Kolkata', now);
  const found: NewAlert[] = [];
  const ids = accounts.map((a) => a._id);

  if (settings.alerts.spend_stopped) {
    const rows = await Metric.aggregate<{ _id: { a: Id; d: string }; s: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -3), $lte: day } } },
      { $group: { _id: { a: '$accountId', d: '$date' }, s: { $sum: '$spendMicros' } } },
    ]);
    for (const a of accounts) {
      const spent = (d: string) => money(rows.find((r) => String(r._id.a) === String(a._id) && r._id.d === d)?.s ?? 0);
      const before = [1, 2, 3].map((n) => spent(addDays(day, -n)));
      if (spent(day) === 0 && before.every((v) => v >= settings.minSpend)) {
        found.push({ kind: 'spend_stopped', key: `spend_stopped:${a._id}:${day}`, urgent: true, day, title: `${a.name} spent nothing yesterday`,
          detail: `It spent about ${f(before.reduce((t, v) => t + v, 0) / 3)} a day before that. Check payments, the account status and whether its ads were paused or rejected.` });
      }
    }
  }

  if (settings.alerts.cpl_spike) {
    const rows = await Metric.aggregate<{ _id: { a: Id; c: string }; name: string; ys: number; yr: number; bs: number; br: number }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -14), $lte: day } } },
      { $sort: { date: 1 } },
      { $group: {
        _id: { a: '$accountId', c: '$campaignId' }, name: { $last: '$campaignName' },
        ys: { $sum: { $cond: [{ $eq: ['$date', day] }, '$spendMicros', 0] } }, yr: { $sum: { $cond: [{ $eq: ['$date', day] }, '$results', 0] } },
        bs: { $sum: { $cond: [{ $lt: ['$date', day] }, '$spendMicros', 0] } }, br: { $sum: { $cond: [{ $lt: ['$date', day] }, '$results', 0] } },
      } },
    ]);
    for (const c of rows) {
      // Too little spend yesterday, or too few leads before, says nothing.
      if (money(c.ys) < settings.minSpend || c.br < 10) continue;
      const normal = money(c.bs) / c.br;
      const cost = c.yr ? money(c.ys) / c.yr : Infinity;
      if (cost > normal * (1 + settings.spikePercent / 100)) {
        found.push({ kind: 'cpl_spike', key: `cpl_spike:${c._id.a}:${c._id.c}:${day}`, urgent: false, day,
          title: `${c.name || 'A campaign'}: ${c.yr ? `${f(cost)} per lead` : 'no leads'} yesterday`,
          detail: `It spent ${f(money(c.ys))} for ${c.yr} lead${c.yr === 1 ? '' : 's'}. Its normal over the 14 days before was ${f(normal)} per lead. One bad day can be noise; two in a row deserve a look.` });
      }
    }
  }

  if (settings.alerts.ad_rejected) {
    const rows = await AdMetric.aggregate<{ _id: { a: Id; ad: string }; name: string; campaign: string; status: string; date: string }>([
      { $match: { tenantId, accountId: { $in: ids }, date: { $gte: addDays(day, -30) } } },
      { $sort: { date: 1 } },
      { $group: { _id: { a: '$accountId', ad: '$adId' }, name: { $last: '$adName' }, campaign: { $last: '$campaignName' }, status: { $last: '$adStatus' }, date: { $last: '$date' } } },
      { $match: { status: 'DISAPPROVED' } },
    ]);
    for (const r of rows) {
      found.push({ kind: 'ad_rejected', key: `ad_rejected:${r._id.a}:${r._id.ad}`, urgent: true, day: r.date, title: `Ad rejected: ${r.name || 'an ad'}`,
        detail: `In the campaign ${r.campaign || 'without a name'}. Open the ad in Ads Manager to see the reason, then fix and resubmit it, or turn it off.` });
    }
    // An ad made in Puppy can be refused before it ever spends, so it has no numbers yet. The same key keeps it to one alert.
    const seen = new Set(found.map((a) => a.key));
    for (const d of await AdDraft.find({ tenantId, $or: LIVE_NETWORKS.map((n) => ({ [`targets.${n}.status`]: 'rejected' })) })) for (const n of LIVE_NETWORKS) {
      const t = d.targets?.[n];
      if (t?.status !== 'rejected' || t.removedAt) continue;
      const key = `ad_rejected:${t.accountId}:${t.ids?.adId}`;
      if (!seen.has(key)) found.push({ kind: 'ad_rejected', key, urgent: true, day: today, title: `Ad rejected: ${d.name}`, detail: t.reviewNote || `${networkName(n)} gave no reason. Open the ad there to see more.` });
    }
  }

  if (settings.alerts.account_problem) {
    for (const a of accounts.filter((x) => x.health === 'problem')) {
      found.push({ kind: 'account_problem', key: `account_problem:${a._id}:${a.healthNote}`, urgent: true, day: today, title: `${a.name}: ${a.healthNote || 'account problem'}`,
        detail: 'Ads in this account may not run until this is fixed. Open the account\'s settings and billing in the ad network.' });
    }
    const lost = await Connection.find({ tenantId, status: 'needs_reconnect', isDemo: false });
    for (const c of lost) {
      found.push({ kind: 'account_problem', key: `account_problem:login:${c._id}`, urgent: true, day: today, title: `Puppy lost access to ${c.login || 'an ad account login'}`,
        detail: 'Numbers stop updating until you reconnect it on the Ad networks page.' });
    }
  }

  if (settings.alerts.budget && settings.monthlyBudget) {
    const brief = await buildBrief(tenantId, now);
    const budget = settings.monthlyBudget;
    if (brief && brief.month.spend >= budget) {
      found.push({ kind: 'budget', key: `budget:${monthStart}:passed`, urgent: true, day: today, title: `This month's spend passed the ${f(budget)} ceiling`,
        detail: `${f(brief.month.spend)} spent so far in ${brief.month.label}. Lower budgets or pause campaigns to stop here.` });
    } else if (brief && brief.month.projected > budget * 1.05) {
      found.push({ kind: 'budget', key: `budget:${monthStart}:pace`, urgent: false, day: today, title: `On pace for ${f(brief.month.projected)} this month`,
        detail: `That is above the ${f(budget)} ceiling. ${f(brief.month.spend)} is spent so far, with ${brief.month.daysLeft} days to go.` });
    }
  }

  const fresh: NewAlert[] = [];
  for (const a of found) {
    const res = await Alert.updateOne({ tenantId, key: a.key }, { $setOnInsert: { ...a, tenantId } }, { upsert: true });
    if (res.upsertedCount) fresh.push(a);
  }
  return fresh;
}

export const toAlertDto = (a: InstanceType<typeof Alert>): AlertDto => ({
  id: String(a._id), kind: a.kind as AlertKind, urgent: a.urgent, title: a.title, detail: a.detail, day: a.day,
  at: (a as any).createdAt.toISOString(), dismissed: !!a.dismissedAt,
});

/** Where the owner chose to hear about things: always in Puppy, and by email when it is set up. */
function emailTo(settings: PerformanceSettings): string[] {
  return settings.channels.email && mailReady() ? settings.channels.emails : [];
}

export async function emailAlerts(tenantId: Id, alerts: NewAlert[]): Promise<void> {
  const tenant = await Tenant.findById(tenantId);
  const to = emailTo(settingsOf(tenant));
  const urgent = alerts.filter((a) => a.urgent);
  if (!to.length || !urgent.length) return;
  for (const address of to) {
    await sendMail({
      to: address, subject: urgent.length === 1 ? `Puppy alert: ${urgent[0]!.title}` : `Puppy: ${urgent.length} urgent alerts`,
      intro: urgent.map((a) => `${a.title}. ${a.detail}`).join('\n\n'),
      button: 'Open Performance', link: `${env.appUrl}/performance`,
      note: 'You get this because alert emails are on in Puppy. The owner can change them under Performance settings.',
    }).catch((e) => console.warn(`[performance] alert email failed: ${e.message}`));
  }
  await Alert.updateMany({ tenantId, key: { $in: urgent.map((a) => a.key) } }, { emailedAt: new Date() });
}

/** Once a day, from 8 in the morning in the workspace's own time zone. */
export async function sendBriefIfDue(tenantId: Id, now = new Date()): Promise<boolean> {
  const tenant = await Tenant.findById(tenantId);
  if (!tenant) return false;
  const tz = tenant.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz, now);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const to = emailTo(settingsOf(tenant));
  if (hour < 8 || tenant.lastBriefDay === today || !to.length) return false;
  const brief = await buildBrief(tenantId, now);
  if (!brief) return false;
  // Marked first, so a slow mail server never sends the same brief twice.
  const claimed = await Tenant.updateOne({ _id: tenantId, lastBriefDay: { $ne: today } }, { lastBriefDay: today });
  if (!claimed.modifiedCount) return false;
  const f = (n: number) => formatMoney(n, brief.currency);
  const open = await Alert.countDocuments({ tenantId, dismissedAt: null, createdAt: { $gt: new Date(now.getTime() - 7 * 864e5) } });
  const lines = [
    `Yesterday: ${f(brief.yesterday.spend)} spent, ${brief.yesterday.leads} leads${brief.yesterday.costPerLead != null ? `, ${f(brief.yesterday.costPerLead)} per lead` : ''}.`,
    `Last 7 days: ${f(brief.last7.spend)}, ${brief.last7.leads} leads${brief.last7.costPerLead != null ? `, ${f(brief.last7.costPerLead)} per lead` : ''}.`,
    `${brief.month.label}: ${f(brief.month.spend)} so far${brief.month.budget ? ` of ${f(brief.month.budget)}` : ''}.`,
    ...brief.notes,
    open ? `${open} alert${open === 1 ? '' : 's'} waiting.` : 'No alerts waiting.',
  ];
  for (const address of to) {
    await sendMail({ to: address, subject: `Puppy brief for ${brief.day}`, intro: lines.join('\n\n'), button: 'Open Performance', link: `${env.appUrl}/performance`,
      note: 'You get this because the daily brief email is on in Puppy. The owner can change it under Performance settings.' })
      .catch((e) => console.warn(`[performance] brief email failed: ${e.message}`));
  }
  return true;
}
