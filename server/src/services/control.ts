import type { ControlAction, ControlDto, ControlLevel } from '@puppy/shared';
import { Account, AdMetric, logActivity, Metric, Tenant, type AccountDoc, type Id } from '../models';
import { metaControl, type ChildStatus, type MetaObject } from '../providers/meta-control';
import { WHOLE_UNITS } from '../providers/meta-publish';
import { money } from './dashboard';
import { addDays, todayIn } from './dates';
import { formatMoney, settingsOf } from './performance';
import { DraftError } from './platforms';
import { mainCurrency, publishLogin } from './publish';

const FIELD = { campaign: 'campaignId', adset: 'adsetId', ad: 'adId' } as const;
export const WORD: Record<ControlLevel, string> = { campaign: 'campaign', adset: 'ad set', ad: 'ad' };
const over = (end: Date | null, now: Date) => !!end && end <= now;

interface Found { token: string; account: AccountDoc; id: string; object: MetaObject; adsets: ChildStatus[] }

/** Only something Puppy has read for this workspace, in an ad account whose login allows changes. */
async function find(tenantId: Id, level: ControlLevel, key: string): Promise<Found> {
  const [accountId, id] = key.split(':') as [string, string];
  const { token, account } = await publishLogin(tenantId, 'meta', accountId);
  const filter = { tenantId, accountId: account!._id, [FIELD[level]]: id };
  if (!(await AdMetric.exists(filter)) && !(level === 'campaign' && await Metric.exists(filter))) throw new DraftError(`Puppy does not know this ${WORD[level]}. Update your numbers and try again.`);
  const object = await metaControl.read(token, level, id);
  if (object.account !== account!.externalId) throw new DraftError(`This ${WORD[level]} is not in that ad account.`);
  const adsets = level === 'campaign' ? await metaControl.children(token, id, 'adsets') : [];
  return { token, account: account!, id, object, adsets };
}

/** The most it can spend: a budget sits on the campaign or on its ad sets, never on an ad. */
function budgetOf(level: ControlLevel, { object, adsets }: Found, now: Date): Pick<ControlDto, 'dailyBudget' | 'totalBudget' | 'budgetOn'> {
  const own = [{ level, ...object }, ...object.above].find((x) => x.dailyBudget || x.totalBudget);
  if (own) return { dailyBudget: own.dailyBudget || null, totalBudget: own.totalBudget || null, budgetOn: own.level };
  const on = adsets.filter((s) => s.own === 'ACTIVE' && !over(s.endsAt, now));
  const sum = (k: 'dailyBudget' | 'totalBudget') => on.reduce((n, s) => n + s[k], 0) || null;
  return { dailyBudget: sum('dailyBudget'), totalBudget: sum('totalBudget'), budgetOn: on.length ? 'adset' : null };
}

/** A warning, not a stop: these are the owner's own ads, wherever they were made. */
async function ceilingWarning(tenantId: Id, account: AccountDoc, daily: number | null, now: Date): Promise<string | null> {
  const { monthlyBudget: ceiling } = settingsOf(await Tenant.findById(tenantId));
  const accounts = await Account.find({ tenantId }).select('currency');
  if (!ceiling || mainCurrency(accounts) !== account.currency) return null;
  const today = todayIn(account.timezone, now), month = today.slice(0, 7);
  const [row] = await Metric.aggregate<{ s: number }>([
    { $match: { tenantId, accountId: { $in: accounts.filter((a) => a.currency === account.currency).map((a) => a._id) }, date: { $gte: `${month}-01`, $lte: today } } },
    { $group: { _id: null, s: { $sum: '$spendMicros' } } },
  ]);
  const spent = money(row?.s ?? 0), f = (n: number) => formatMoney(n, account.currency);
  if (spent >= ceiling) return `You have spent ${f(spent)} this month, which has reached your monthly ceiling of ${f(ceiling)}.`;
  const last = addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
  const days = Number(last.slice(8)) - Number(today.slice(8)) + 1;
  if (!daily || spent + daily * days <= ceiling) return null;
  return `At ${f(daily)} a day it could spend ${f(daily * days)} by the end of the month, on top of ${f(spent)} already spent. That is above your monthly ceiling of ${f(ceiling)}.`;
}

async function toDto(tenantId: Id, level: ControlLevel, key: string, f: Found, now: Date): Promise<ControlDto> {
  const { object, account, adsets } = f;
  const unit = WHOLE_UNITS.has(account.currency) ? 1 : 100;
  const b = budgetOf(level, f, now);
  const dailyBudget = b.dailyBudget && b.dailyBudget / unit, totalBudget = b.totalBudget && b.totalBudget / unit;
  const state = object.own === 'ACTIVE' ? 'on' : object.own === 'PAUSED' ? 'paused' : 'closed';
  const warnings: string[] = [];
  if (state === 'paused') {
    for (const a of object.above.filter((x) => x.own !== 'ACTIVE')) warnings.push(`Its ${WORD[a.level]} "${a.name}" is also paused. This ${WORD[level]} will not run until you restart that too.`);
    if (level === 'campaign' && !adsets.some((s) => s.own === 'ACTIVE')) warnings.push('All of its ad sets are paused too. Nothing will run until you restart at least one of them.');
    if (over(object.endsAt, now) || object.above.some((x) => over(x.endsAt, now))) warnings.push('Its end date has passed, so it will not run until you change that date in Meta Ads Manager.');
    if (account.health === 'problem') warnings.push(`Meta reports a problem with this ad account: ${account.healthNote}. Ads may not run until it is fixed.`);
    const ceiling = await ceilingWarning(tenantId, account, dailyBudget, now);
    if (ceiling) warnings.push(ceiling);
  }
  return { level, key, name: object.name, account: account.name, currency: account.currency, state, status: object.effective, dailyBudget, totalBudget, budgetOn: b.budgetOn, warnings };
}

export async function readControl(tenantId: Id, level: ControlLevel, key: string, now = new Date()): Promise<ControlDto> {
  return toDto(tenantId, level, key, await find(tenantId, level, key), now);
}

/** Saves Meta's new statuses, so every page agrees before the next hourly update. */
async function save(tenantId: Id, level: ControlLevel, { token, account, id }: Found, effective: string): Promise<void> {
  const mine = { tenantId, accountId: account._id };
  if (level === 'ad') return void await AdMetric.updateMany({ ...mine, adId: id }, { adStatus: effective });
  if (level === 'adset') await AdMetric.updateMany({ ...mine, adsetId: id }, { adsetStatus: effective });
  else await Metric.updateMany({ ...mine, campaignId: id }, { campaignStatus: effective });
  // Pausing a campaign or ad set changes the state of everything inside it.
  const [adsets, ads] = await Promise.all([level === 'campaign' ? metaControl.children(token, id, 'adsets') : [], metaControl.children(token, id, 'ads')]);
  const writes = [
    ...adsets.map((s) => ({ updateMany: { filter: { ...mine, adsetId: s.id }, update: { $set: { adsetStatus: s.effective } } } })),
    ...ads.map((a) => ({ updateMany: { filter: { ...mine, adId: a.id }, update: { $set: { adStatus: a.effective } } } })),
  ];
  if (writes.length) await AdMetric.bulkWrite(writes, { ordered: false });
}

export async function changeControl(tenantId: Id, actor: string, level: ControlLevel, key: string, action: ControlAction): Promise<{ status: string }> {
  const found = await find(tenantId, level, key);
  const { token, id, object } = found;
  const want = action === 'pause' ? 'PAUSED' : 'ACTIVE';
  if (object.own !== 'ACTIVE' && object.own !== 'PAUSED') throw new DraftError(`This ${WORD[level]} is archived or deleted at Meta, so it cannot be changed.`);
  const changed = object.own !== want;
  if (changed) {
    await metaControl.setStatus(token, id, want);
    await logActivity(tenantId, actor, `${action === 'pause' ? 'Paused' : 'Restarted'} the ${WORD[level]} "${object.name}" on Meta`);
  }
  // The change is made. A problem reading it back must not look like a failure.
  let status = changed ? want : object.effective;
  const note = (e: unknown) => console.warn(`[control] ${level} status not read back: ${(e as Error).message}`);
  if (changed) {
    // Meta can answer with the old state for a moment.
    await metaControl.read(token, level, id).then((now) => { if (now.own === want) status = now.effective; }, note);
  }
  await save(tenantId, level, found, status).catch(note);
  return { status };
}
