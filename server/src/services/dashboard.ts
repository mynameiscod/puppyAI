import type { AccountDto, AccountRow, ActionItem, CampaignRow, DashboardDto, Insight, LiveNetwork, NetworkRow, Totals } from '@puppy/shared';
import { LIVE_NETWORKS, networkName } from '@puppy/shared';
import { Account, Connection, Metric, Tenant, type AccountDoc, type Id } from '../models';
import { addDays, eachDay, todayIn } from './dates';

export const RESULT_LABEL: Record<LiveNetwork, string> = { meta: 'Leads', google: 'Conversions', openai: 'Conversions' };
export const money = (micros: number) => Math.round(micros / 10_000) / 100;
export const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

interface Sum { spend: number; impressions: number; clicks: number; results: number }
const zero = (): Sum => ({ spend: 0, impressions: 0, clicks: 0, results: 0 });
const add = (t: Sum, r: Sum) => { t.spend += r.spend; t.impressions += r.impressions; t.clicks += r.clicks; t.results += r.results; };
export const isRunning = (status: string) => ['ACTIVE', 'ENABLED'].includes(String(status).toUpperCase());
const totals = (s: Sum): Totals => ({
  spend: money(s.spend), impressions: s.impressions, clicks: s.clicks,
  ctr: ratio(s.clicks, s.impressions), cpc: ratio(money(s.spend), s.clicks),
});

export const toAccountDto = (a: AccountDoc): AccountDto => ({
  id: String(a._id), externalId: a.externalId, network: a.network, name: a.name, currency: a.currency, timezone: a.timezone,
  health: a.health as AccountDto['health'], healthNote: a.healthNote, syncState: a.syncState, syncError: a.syncError ?? null,
  lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null,
});

/** Compares campaigns only inside one network, because each network counts results in its own way. */
export function findInsights(networks: NetworkRow[], campaigns: CampaignRow[], previousSpend: Record<LiveNetwork, number>, format: (n: number) => string): Insight[] {
  const out: Insight[] = [];
  for (const n of networks) {
    const one = n.network === 'meta' ? 'lead' : 'conversion';
    const many = n.resultsLabel.toLowerCase();
    const where = networks.length > 1 ? ` on ${networkName(n.network)}` : '';
    const mine = campaigns.filter((c) => c.network === n.network);
    const average = n.costPerResult;
    const before = previousSpend[n.network];
    if (n.results >= 10 && n.previousResults >= 10 && before > 0) {
      const change = Math.round((n.results / n.previousResults - 1) * 100);
      const spend = Math.round((n.spend / before - 1) * 100);
      const say = (v: number) => (v === 0 ? 'stayed the same' : `went ${v > 0 ? 'up' : 'down'} ${Math.abs(v)}%`);
      if (Math.abs(change) >= 10) out.push({ id: `volume-${n.network}`, tone: change >= spend ? 'good' : 'watch', title: `${n.resultsLabel}${where} ${say(change)}`, detail: `Spend ${say(spend)} over the same time.` });
    }
    if (average && mine.length > 1) {
      // Under 10 results, one lucky or unlucky day decides the cost.
      const proven = mine.filter((c) => c.results >= 10 && c.costPerResult !== null).sort((a, b) => a.costPerResult! - b.costPerResult!);
      const best = proven[0];
      const worst = proven.at(-1);
      if (best && best.costPerResult! <= average * 0.8) out.push({ id: `best-${n.network}`, tone: 'good', title: `Cheapest ${many}${where}: ${best.name}`, detail: `${format(best.costPerResult!)} each, against ${format(average)} on average. Check that these people become customers before spending more.` });
      if (worst && worst.costPerResult! >= average * 1.3) out.push({ id: `worst-${n.network}`, tone: 'watch', title: `Most expensive ${many}${where}: ${worst.name}`, detail: `${format(worst.costPerResult!)} each, against ${format(average)} on average.` });
      const silent = mine.filter((c) => c.results === 0 && c.spend >= average * 3).sort((a, b) => b.spend - a.spend)[0];
      if (silent) out.push({ id: `silent-${n.network}`, tone: 'watch', title: `No ${many} yet: ${silent.name}`, detail: `It spent ${format(silent.spend)}. That would normally bring about ${Math.round(silent.spend / average)}. It may have a different goal, such as messages or views, which Puppy does not count as a ${one}.` });
    }
    const top = [...mine].sort((a, b) => b.spend - a.spend)[0];
    if (top && mine.length > 2 && n.spend > 0 && top.spend / n.spend >= 0.5) out.push({ id: `share-${n.network}`, tone: 'info', title: `${Math.round((top.spend / n.spend) * 100)}% of spend${where} is in one campaign`, detail: `${top.name}. If it stops, most of your ads stop with it.` });
  }
  return out;
}

/** The same accounts, currency and filter rules for every page that shows numbers. */
export async function pickAccounts(tenantId: Id, wantedCurrency?: string, only: string[] = []) {
  const [tenant, allAccounts] = await Promise.all([Tenant.findById(tenantId), Account.find({ tenantId }).sort({ network: 1, name: 1 })]);
  const currencies = [...new Set(allAccounts.map((a) => a.currency))].sort((a, b) => Number(b === 'INR') - Number(a === 'INR') || a.localeCompare(b));
  const currency = wantedCurrency && currencies.includes(wantedCurrency) ? wantedCurrency : currencies[0] ?? 'INR';
  // Rupees and dollars are never added together. The page shows one currency at a time.
  const inCurrency = allAccounts.filter((a) => a.currency === currency);
  // An account that was removed or is in another currency drops out of the filter. With none left, all are shown.
  const picked = inCurrency.filter((a) => only.includes(String(a._id)));
  return { tenant, allAccounts, currencies, currency, inCurrency, picked, accounts: picked.length ? picked : inCurrency };
}

export async function buildDashboard(tenantId: Id, days: number, wantedCurrency?: string, now = new Date(), only: string[] = []): Promise<DashboardDto> {
  const [{ tenant, allAccounts, currencies, currency, inCurrency, picked, accounts }, connections] = await Promise.all([
    pickAccounts(tenantId, wantedCurrency, only), Connection.find({ tenantId }),
  ]);
  const to = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const from = addDays(to, 1 - days);
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, 1 - days);

  const rows = await Metric.aggregate<{ _id: { a: Id; c: string; d: string }; name: string; status: string } & Sum>([
    { $match: { tenantId, accountId: { $in: accounts.map((a) => a._id) }, date: { $gte: addDays(previousFrom, -2) } } },
    { $group: {
      _id: { a: '$accountId', c: '$campaignId', d: '$date' }, name: { $last: '$campaignName' }, status: { $last: '$campaignStatus' },
      spend: { $sum: '$spendMicros' }, impressions: { $sum: '$impressions' }, clicks: { $sum: '$clicks' }, results: { $sum: '$results' },
    } },
    { $sort: { '_id.d': 1 } },
  ]);

  const byAccount = new Map(accounts.map((a) => [String(a._id), {
    doc: a, current: zero(), previous: zero(), days: new Map<string, Sum>(),
  }]));
  const campaigns = new Map<string, { name: string; status: string; account: AccountDoc; sum: Sum }>();
  const perDay = new Map<string, Record<LiveNetwork, Sum>>();

  for (const r of rows) {
    const entry = byAccount.get(String(r._id.a))!;
    const date = r._id.d;
    const day = entry.days.get(date) ?? zero();
    add(day, r);
    entry.days.set(date, day);
    if (date >= previousFrom && date <= previousTo) add(entry.previous, r);
    if (date < from || date > to) continue;
    add(entry.current, r);
    const key = `${r._id.a}:${r._id.c}`;
    const c = campaigns.get(key) ?? { name: '', status: '', account: entry.doc, sum: zero() };
    c.name = r.name; c.status = r.status;
    add(c.sum, r);
    campaigns.set(key, c);
    const d = perDay.get(date) ?? { meta: zero(), google: zero(), openai: zero() };
    add(d[entry.doc.network], r);
    perDay.set(date, d);
  }

  const current = zero();
  const previous = zero();
  const previousSpend: Record<LiveNetwork, number> = { meta: 0, google: 0, openai: 0 };
  const networks: NetworkRow[] = [];
  const synced = new Set<LiveNetwork>();
  for (const network of LIVE_NETWORKS) {
    const mine = [...byAccount.values()].filter((e) => e.doc.network === network);
    if (!mine.length) continue;
    if (mine.some((e) => e.doc.lastSyncedAt)) synced.add(network);
    const sum = zero();
    const before = zero();
    for (const e of mine) { add(sum, e.current); add(before, e.previous); }
    add(current, sum);
    add(previous, before);
    previousSpend[network] = money(before.spend);
    networks.push({ network, accounts: mine.length, ...totals(sum), results: sum.results, resultsLabel: RESULT_LABEL[network], costPerResult: ratio(money(sum.spend), sum.results),
      previousResults: before.results, previousCostPerResult: ratio(money(before.spend), before.results) });
  }

  const accountRows: AccountRow[] = [...byAccount.values()].map((e) => {
    const yesterday = addDays(todayIn(e.doc.timezone, now), -1);
    return {
      ...toAccountDto(e.doc), ...totals(e.current), results: e.current.results, costPerResult: ratio(money(e.current.spend), e.current.results), previousSpend: money(e.previous.spend),
      impressionsLastDay: e.doc.lastSyncedAt ? e.days.get(yesterday)?.impressions ?? 0 : null,
    };
  }).sort((a, b) => b.spend - a.spend);

  const actions: ActionItem[] = [];
  const push = (i: Omit<ActionItem, 'link' | 'linkLabel'> & Partial<ActionItem>) => actions.push({ link: null, linkLabel: null, ...i });

  for (const c of connections) {
    const name = networkName(c.network);
    if (c.status === 'needs_reconnect') {
      push({ id: `reconnect-${c._id}`, severity: 'critical', evidence: 'fact', title: `Reconnect ${name}`, detail: `Access for ${c.login} has ended, so these numbers have stopped updating.`, link: '/networks', linkLabel: 'Reconnect' });
    } else if (c.status === 'choose_accounts') {
      push({ id: `choose-${c._id}`, severity: 'warning', evidence: 'fact', title: `Choose ${name} accounts`, detail: `${c.login} is signed in, but no ad account has been picked yet.`, link: `/connections/${c._id}/accounts`, linkLabel: 'Choose accounts' });
    } else if (c.tokenExpiresAt && c.tokenExpiresAt.getTime() - now.getTime() < 7 * 864e5) {
      push({ id: `expiring-${c._id}`, severity: 'warning', evidence: 'fact', title: `${name} access ends soon`, detail: `Reconnect before ${c.tokenExpiresAt.toISOString().slice(0, 10)} to avoid a gap in your numbers.`, link: '/networks', linkLabel: 'Reconnect' });
    }
  }

  const format = (n: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);
  for (const e of byAccount.values()) {
    const a = e.doc;
    const id = String(a._id);
    if (a.health === 'problem') {
      push({ id: `health-${id}`, severity: 'critical', evidence: 'fact', title: `${a.name} has an account problem`, detail: `${networkName(a.network)} reports: ${a.healthNote}. Fix it in ${networkName(a.network)} directly.` });
    }
    if (a.syncState === 'error' && a.syncError) {
      push({ id: `sync-${id}`, severity: 'warning', evidence: 'missing', title: `${a.name} did not update`, detail: a.syncError, link: '/networks', linkLabel: 'View account' });
    }
    const today = todayIn(a.timezone, now);
    // Only judge yesterday once it has ended and been read. Otherwise a late sync looks like a stopped campaign.
    if (!a.lastSyncedAt || todayIn(a.timezone, a.lastSyncedAt) !== today) continue;
    const last = e.days.get(addDays(today, -1)) ?? zero();
    const week = zero();
    for (let i = 2; i <= 8; i++) add(week, e.days.get(addDays(today, -i)) ?? zero());
    if (last.impressions === 0 && week.impressions > 0) {
      push({ id: `stopped-${id}`, severity: 'critical', evidence: 'fact', title: `${a.name} showed no ads yesterday`, detail: `It averaged ${Math.round(week.impressions / 7).toLocaleString('en-IN')} views a day the week before. Check budget, schedule, review status and billing. The cause is not confirmed.` });
    } else if (week.spend > 0 && last.spend >= 1.5 * (week.spend / 7)) {
      push({ id: `spike-${id}`, severity: 'warning', evidence: 'check', title: `${a.name} spent more than usual`, detail: `${format(money(last.spend))} yesterday against a 7-day average of ${format(money(week.spend / 7))}. Networks can go over a daily budget and even it out later, so check the month before changing anything.` });
    }
  }
  for (const n of networks) {
    const old = n.previousCostPerResult;
    if (old && n.costPerResult && n.results >= 30 && n.previousResults >= 30 && n.costPerResult >= old * 1.25) {
      push({ id: `cost-${n.network}`, severity: 'warning', evidence: 'check', title: `${networkName(n.network)} cost per ${n.network === 'meta' ? 'lead' : 'conversion'} is up ${Math.round((n.costPerResult / old - 1) * 100)}%`, detail: `${format(n.costPerResult)} now, ${format(old)} in the period before. Look at creatives, audience and landing page before moving budget.` });
    }
  }
  if (accounts.length) {
    push({ id: 'no-revenue', severity: 'info', evidence: 'missing', title: 'Paid customers are not measured yet', detail: 'Puppy can see ad spend but not your sales. Real return on spend needs your CRM and payments, which come in a later version.' });
  }
  const order = { critical: 0, warning: 1, info: 2 };
  actions.sort((a, b) => order[a.severity] - order[b.severity]);

  const campaignRows: CampaignRow[] = [...campaigns.entries()].map(([key, c]) => ({
    key, name: c.name || 'Unnamed campaign', network: c.account.network, account: c.account.name, status: c.status, running: isRunning(c.status),
    spend: money(c.sum.spend), impressions: c.sum.impressions, clicks: c.sum.clicks, ctr: ratio(c.sum.clicks, c.sum.impressions),
    results: c.sum.results, costPerResult: ratio(money(c.sum.spend), c.sum.results),
  })).sort((a, b) => b.spend - a.spend);
  const onDay = (date: string, network: LiveNetwork) => {
    if (!synced.has(network)) return null;
    const s = perDay.get(date)?.[network] ?? zero();
    return { ...s, spend: money(s.spend) };
  };

  const syncTimes = accounts.flatMap((a) => (a.lastSyncedAt ? [a.lastSyncedAt.getTime()] : []));
  return {
    mode: !allAccounts.length ? 'empty' : allAccounts.some((a) => a.isDemo) ? 'demo' : 'live',
    range: { days, from, to, previousFrom, previousTo }, currency, currencies,
    totals: totals(current), previous: totals(previous),
    series: eachDay(from, to).map((date) => ({
      date, meta: onDay(date, 'meta'), google: onDay(date, 'google'), openai: onDay(date, 'openai'),
    })),
    networks, accounts: accountRows,
    campaigns: campaignRows, insights: findInsights(networks, campaignRows, previousSpend, format),
    choices: inCurrency.map((a) => ({ id: String(a._id), name: a.name, network: a.network })), selected: picked.map((a) => String(a._id)),
    actions, syncing: allAccounts.some((a) => a.syncState === 'queued' || a.syncState === 'syncing'),
    // The oldest account decides how fresh the page is.
    lastSyncedAt: syncTimes.length && syncTimes.length === accounts.length ? new Date(Math.min(...syncTimes)).toISOString() : null,
  };
}
