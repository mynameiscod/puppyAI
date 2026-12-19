import type { AccountDto, AccountRow, ActionItem, DashboardDto, LiveNetwork, NetworkRow, Totals } from '@puppy/shared';
import { networkName } from '@puppy/shared';
import { Account, Connection, Metric, Tenant, type AccountDoc, type Id } from '../models';
import { addDays, eachDay, todayIn } from './dates';

const RESULT_LABEL: Record<LiveNetwork, string> = { meta: 'Leads', google: 'Conversions' };
const money = (micros: number) => Math.round(micros / 10_000) / 100;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

interface Sum { spend: number; impressions: number; clicks: number; results: number }
const zero = (): Sum => ({ spend: 0, impressions: 0, clicks: 0, results: 0 });
const add = (t: Sum, r: Sum) => { t.spend += r.spend; t.impressions += r.impressions; t.clicks += r.clicks; t.results += r.results; };
const totals = (s: Sum): Totals => ({
  spend: money(s.spend), impressions: s.impressions, clicks: s.clicks,
  ctr: ratio(s.clicks, s.impressions), cpc: ratio(money(s.spend), s.clicks),
});

export const toAccountDto = (a: AccountDoc): AccountDto => ({
  id: String(a._id), externalId: a.externalId, network: a.network, name: a.name, currency: a.currency, timezone: a.timezone,
  health: a.health as AccountDto['health'], healthNote: a.healthNote, syncState: a.syncState, syncError: a.syncError ?? null,
  lastSyncedAt: a.lastSyncedAt?.toISOString() ?? null,
});

export async function buildDashboard(tenantId: Id, days: number, wantedCurrency?: string, now = new Date()): Promise<DashboardDto> {
  const [tenant, allAccounts, connections] = await Promise.all([
    Tenant.findById(tenantId), Account.find({ tenantId }).sort({ network: 1, name: 1 }), Connection.find({ tenantId }),
  ]);
  const to = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const from = addDays(to, 1 - days);
  const previousTo = addDays(from, -1);
  const previousFrom = addDays(previousTo, 1 - days);

  const currencies = [...new Set(allAccounts.map((a) => a.currency))].sort((a, b) => Number(b === 'INR') - Number(a === 'INR') || a.localeCompare(b));
  const currency = wantedCurrency && currencies.includes(wantedCurrency) ? wantedCurrency : currencies[0] ?? 'INR';
  // Rupees and dollars are never added together. The page shows one currency at a time.
  const accounts = allAccounts.filter((a) => a.currency === currency);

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
  const perDay = new Map<string, Record<LiveNetwork, number>>();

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
    const d = perDay.get(date) ?? { meta: 0, google: 0 };
    d[entry.doc.network] += r.spend;
    perDay.set(date, d);
  }

  const current = zero();
  const previous = zero();
  const networks: NetworkRow[] = [];
  const synced = new Set<LiveNetwork>();
  for (const network of ['meta', 'google'] as const) {
    const mine = [...byAccount.values()].filter((e) => e.doc.network === network);
    if (!mine.length) continue;
    if (mine.some((e) => e.doc.lastSyncedAt)) synced.add(network);
    const sum = zero();
    for (const e of mine) { add(sum, e.current); add(previous, e.previous); }
    add(current, sum);
    networks.push({ network, accounts: mine.length, ...totals(sum), results: sum.results, resultsLabel: RESULT_LABEL[network], costPerResult: ratio(money(sum.spend), sum.results) });
  }

  const accountRows: AccountRow[] = [...byAccount.values()].map((e) => {
    const yesterday = addDays(todayIn(e.doc.timezone, now), -1);
    return {
      ...toAccountDto(e.doc), spend: money(e.current.spend), previousSpend: money(e.previous.spend),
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
    const before = zero();
    for (const e of byAccount.values()) if (e.doc.network === n.network) add(before, e.previous);
    const old = ratio(money(before.spend), before.results);
    if (old && n.costPerResult && n.results >= 30 && before.results >= 30 && n.costPerResult >= old * 1.25) {
      push({ id: `cost-${n.network}`, severity: 'warning', evidence: 'check', title: `${networkName(n.network)} cost per ${n.network === 'meta' ? 'lead' : 'conversion'} is up ${Math.round((n.costPerResult / old - 1) * 100)}%`, detail: `${format(n.costPerResult)} now, ${format(old)} in the period before. Look at creatives, audience and landing page before moving budget.` });
    }
  }
  if (accounts.length) {
    push({ id: 'no-revenue', severity: 'info', evidence: 'missing', title: 'Paid customers are not measured yet', detail: 'Puppy can see ad spend but not your sales. Real return on spend needs your CRM and payments, which come in a later version.' });
  }
  const order = { critical: 0, warning: 1, info: 2 };
  actions.sort((a, b) => order[a.severity] - order[b.severity]);

  const syncTimes = accounts.flatMap((a) => (a.lastSyncedAt ? [a.lastSyncedAt.getTime()] : []));
  return {
    mode: !allAccounts.length ? 'empty' : allAccounts.some((a) => a.isDemo) ? 'demo' : 'live',
    range: { days, from, to, previousFrom, previousTo }, currency, currencies,
    totals: totals(current), previous: totals(previous),
    series: eachDay(from, to).map((date) => ({
      date,
      meta: synced.has('meta') ? money(perDay.get(date)?.meta ?? 0) : null,
      google: synced.has('google') ? money(perDay.get(date)?.google ?? 0) : null,
    })),
    networks, accounts: accountRows,
    campaigns: [...campaigns.entries()].map(([key, c]) => ({
      key, name: c.name || 'Unnamed campaign', network: c.account.network, account: c.account.name, status: c.status,
      spend: money(c.sum.spend), clicks: c.sum.clicks, ctr: ratio(c.sum.clicks, c.sum.impressions),
      results: c.sum.results, costPerResult: ratio(money(c.sum.spend), c.sum.results),
    })).sort((a, b) => b.spend - a.spend).slice(0, 10),
    actions, syncing: allAccounts.some((a) => a.syncState === 'queued' || a.syncState === 'syncing'),
    // The oldest account decides how fresh the page is.
    lastSyncedAt: syncTimes.length && syncTimes.length === accounts.length ? new Date(Math.min(...syncTimes)).toISOString() : null,
  };
}
