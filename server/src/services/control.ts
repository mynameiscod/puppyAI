import type { ControlAction, ControlDto, ControlLevel } from '@puppy/shared';
import { Account, AdDraft, AdMetric, Connection, logActivity, Metric, Tenant, type AccountDoc, type ConnectionDoc, type Id } from '../models';
import type { AdControl, ChildStatus, ControlObject, Parents } from '../providers/ad-control';
import { metaControl } from '../providers/meta-control';
import { openaiControl } from '../providers/openai-control';
import { money } from './dashboard';
import { addDays, todayIn } from './dates';
import { formatMoney, settingsOf } from './performance';
import { DraftError } from './platforms';
import { mainCurrency, publishLogin } from './publish';
import { readTokens } from './sync';

const CONTROLS: Partial<Record<string, AdControl>> = { meta: metaControl, openai: openaiControl };

const FIELD = { campaign: 'campaignId', adset: 'adsetId', ad: 'adId' } as const;
const word = (c: AdControl, level: ControlLevel) => (level === 'adset' ? c.group : level);
const over = (end: Date | null, now: Date) => !!end && end <= now;

export interface Located { control: AdControl; token: string; account: AccountDoc; id: string; parents: Parents }
interface Found extends Located { object: ControlObject; adsets: ChildStatus[] }
type Allowed = 'canControl' | 'canPublish';

/** Changing ads needs the owner's own yes on the Ad networks page: at Meta a second sign-in, for ChatGPT Ads a switch. */
async function controlLogin(tenantId: Id, accountId: string, need: Allowed): Promise<{ control: AdControl; token: string; account: AccountDoc }> {
  const account = await Account.findOne({ _id: accountId, tenantId, isDemo: false });
  if (!account) throw new DraftError('That ad account is no longer connected.');
  const control = CONTROLS[account.network];
  if (!control) throw new DraftError('Puppy cannot pause or restart ads on this network yet.');
  // At Meta one permission covers all of it.
  if (account.network === 'meta') return { control, account, token: (await publishLogin(tenantId, 'meta', accountId)).token };
  const connection = (await Connection.findOne({ _id: account.connectionId, tenantId, isDemo: false }).select('+sealedToken')) as ConnectionDoc | null;
  if (!connection?.[need]) throw new DraftError(`Turn on ${need === 'canPublish' ? 'ad creation and editing' : 'pause and restart'} for ${control.name} on the Ad networks page first.`);
  if (connection.status === 'needs_reconnect') throw new DraftError(`Add a new ${control.name} key on the Ad networks page first.`);
  return { control, account, token: readTokens(connection).accessToken };
}

/** Only something Puppy has read for this workspace, in an ad account whose login allows changes. */
export async function locate(tenantId: Id, level: ControlLevel, key: string, need: Allowed): Promise<Located> {
  const [accountId, id] = key.split(':') as [string, string];
  const { control, token, account } = await controlLogin(tenantId, accountId, need);
  const filter = { tenantId, accountId: account._id, [FIELD[level]]: id };
  const known = await AdMetric.findOne(filter).sort({ date: -1 }).select('adsetId campaignId');
  // An ad made in Puppy is known before it has any numbers.
  const at = `targets.${account.network}`;
  const made = known ? null : (await AdDraft.findOne({ tenantId, [`${at}.accountId`]: account._id, [`${at}.ids.${FIELD[level]}`]: id }))?.targets?.[account.network]?.ids;
  if (!known && !made && !(level === 'campaign' && await Metric.exists(filter))) throw new DraftError(`Puppy does not know this ${word(control, level)}. Update your numbers and try again.`);
  return { control, token, account, id, parents: { adsetId: known?.adsetId ?? made?.adsetId ?? '', campaignId: known?.campaignId ?? made?.campaignId ?? '' } };
}

async function find(tenantId: Id, level: ControlLevel, key: string): Promise<Found> {
  const at = await locate(tenantId, level, key, 'canControl');
  const { control, token, account, id, parents } = at;
  const object = await control.read(token, level, id, parents);
  if (object.account !== null && object.account !== account.externalId) throw new DraftError(`This ${word(control, level)} is not in that ad account.`);
  const adsets = level === 'campaign' ? await control.children(token, id, 'adsets') : [];
  return { ...at, object, adsets };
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
export async function ceilingWarning(tenantId: Id, account: AccountDoc, daily: number | null, now: Date): Promise<string | null> {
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
  const { control, object, account, adsets } = f;
  const unit = control.unit(account.currency), what = word(control, level);
  const b = budgetOf(level, f, now);
  const dailyBudget = b.dailyBudget && b.dailyBudget / unit, totalBudget = b.totalBudget && b.totalBudget / unit;
  const state = object.own === 'ACTIVE' ? 'on' : object.own === 'PAUSED' ? 'paused' : 'closed';
  const warnings: string[] = [];
  if (state === 'paused') {
    for (const a of object.above.filter((x) => x.own !== 'ACTIVE')) warnings.push(`Its ${word(control, a.level)} "${a.name}" is also paused. This ${what} will not run until you restart that too.`);
    if (level === 'campaign' && !adsets.some((s) => s.own === 'ACTIVE')) warnings.push(`All of its ${control.group}s are paused too. Nothing will run until you restart at least one of them.`);
    if (over(object.endsAt, now) || object.above.some((x) => over(x.endsAt, now))) warnings.push(`Its end date has passed, so it will not run until you change that date in ${control.manager}.`);
    if (account.health === 'problem') warnings.push(`${control.name} reports a problem with this ad account: ${account.healthNote}. Ads may not run until it is fixed.`);
    warnings.push(...object.issues ?? []);
    const ceiling = await ceilingWarning(tenantId, account, dailyBudget, now);
    if (ceiling) warnings.push(ceiling);
  }
  return { level, key, name: object.name, account: account.name, currency: account.currency, state, status: object.effective, dailyBudget, totalBudget, budgetOn: b.budgetOn, warnings, blocked: (state === 'paused' && object.blocked) || null };
}

export async function readControl(tenantId: Id, level: ControlLevel, key: string, now = new Date()): Promise<ControlDto> {
  return toDto(tenantId, level, key, await find(tenantId, level, key), now);
}

/** Saves the network's new statuses, so every page agrees before the next hourly update. */
async function save(tenantId: Id, level: ControlLevel, { control, token, account, id }: Found, status: string): Promise<void> {
  const mine = { tenantId, accountId: account._id };
  if (level === 'ad') return void await AdMetric.updateMany({ ...mine, adId: id }, { adStatus: status });
  if (level === 'adset') await AdMetric.updateMany({ ...mine, adsetId: id }, { adsetStatus: status });
  else await Metric.updateMany({ ...mine, campaignId: id }, { campaignStatus: status });
  if (!control.cascades) return;
  // Pausing a campaign or ad set changes the state of everything inside it.
  const [adsets, ads] = await Promise.all([level === 'campaign' ? control.children(token, id, 'adsets') : [], control.children(token, id, 'ads')]);
  const writes = [
    ...adsets.map((s) => ({ updateMany: { filter: { ...mine, adsetId: s.id }, update: { $set: { adsetStatus: s.effective } } } })),
    ...ads.map((a) => ({ updateMany: { filter: { ...mine, adId: a.id }, update: { $set: { adStatus: a.effective } } } })),
  ];
  if (writes.length) await AdMetric.bulkWrite(writes, { ordered: false });
}

export async function changeControl(tenantId: Id, actor: string, level: ControlLevel, key: string, action: ControlAction): Promise<{ status: string }> {
  const found = await find(tenantId, level, key);
  const { control, token, id, object, parents } = found, what = word(control, level);
  const want = action === 'pause' ? 'PAUSED' : 'ACTIVE';
  if (object.own !== 'ACTIVE' && object.own !== 'PAUSED') throw new DraftError(`This ${what} is archived or deleted at ${control.name}, so it cannot be changed.`);
  if (action === 'restart' && object.own === 'PAUSED' && object.blocked) throw new DraftError(object.blocked);
  const changed = object.own !== want;
  if (changed) {
    await control.setStatus(token, level, id, want);
    await logActivity(tenantId, actor, `${action === 'pause' ? 'Paused' : 'Restarted'} the ${what} "${object.name}" on ${control.name}`);
  }
  // The change is made. A problem reading it back must not look like a failure.
  let status = changed ? want : object.effective;
  const note = (e: unknown) => console.warn(`[control] ${level} status not read back: ${(e as Error).message}`);
  if (changed) {
    // The network can answer with the old state for a moment.
    await control.read(token, level, id, parents).then((now) => { if (now.own === want) status = now.effective; }, note);
  }
  await save(tenantId, level, found, control.cascades ? status : want).catch(note);
  return { status };
}
