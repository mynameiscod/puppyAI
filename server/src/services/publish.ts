import { rm } from 'node:fs/promises';
import { Types } from 'mongoose';
import { ADVANTAGE_AGES, advantageAgesOk, CHATGPT_LIMITS, connectsWithKey, dailyLimitOf, DRAFT_LIMITS, insideOf, insideText, LIVE_NETWORKS, placementProblem, type AdDraftDto, type IdeaCta, type LiveNetwork } from '@puppy/shared';
import { Account, AdDraft, Connection, IdeaSet, logActivity, Metric, Tenant, type AccountDoc, type AdDraftDoc, type ConnectionDoc, type Id } from '../models';
import { ProviderError } from '../providers';
import { whereOf, whoOf } from './audience';
import { money } from './dashboard';
import { addDays, todayIn } from './dates';
import { mediaPath } from './media-path';
import { formatMoney, settingsOf } from './performance';
import { DraftError, PLATFORMS, type AdPlatform, type Frame, type Job, type Login, type Target, type Wait } from './platforms';
import { placeOf } from './places';
import { readTokens } from './sync';

// Longer than any upload and wait together. A job that died with the server never finishes on its own.
const STALE = 30 * 60_000;

export function platform(network: LiveNetwork): AdPlatform {
  const p = PLATFORMS[network];
  if (!p) throw new DraftError('Puppy cannot create ads on this platform yet.');
  return p;
}

/** The platforms chosen for an ad, each with its own part. */
export const targetsOf = (d: AdDraftDoc): [LiveNetwork, Target][] =>
  LIVE_NETWORKS.flatMap((n) => { const t = d.targets?.[n]; return t ? [[n, t] as [LiveNetwork, Target]] : []; });
/** Not created yet: a draft, or a failed try. */
export const isOpen = (t: { status: string }) => t.status === 'draft' || t.status === 'failed';
const isBusy = (t: { status: string }) => t.status === 'approved' || t.status === 'publishing';
export const openTargets = (d: AdDraftDoc) => targetsOf(d).filter(([, t]) => isOpen(t));
/** An ad can be edited until every platform has it. While one is being created, nothing may change under it. */
export const canEdit = (d: AdDraftDoc) => !targetsOf(d).some(([, t]) => isBusy(t)) && (!targetsOf(d).length || !!openTargets(d).length);
/** Matches the draft only while every platform is still as it was read. */
export const asRead = (d: AdDraftDoc): Record<string, unknown> => ({ _id: d._id, ...Object.fromEntries(LIVE_NETWORKS.map((n) => [`targets.${n}.status`, d.targets?.[n]?.status ?? null])) });
const some = (status: object) => ({ $or: LIVE_NETWORKS.map((n) => ({ [`targets.${n}.status`]: status })) });

/** The login to publish with. Only one where the owner turned on ad creation will do. */
export async function publishLogin(tenantId: Id, network: LiveNetwork, accountId?: Id | string | null): Promise<{ connection: ConnectionDoc; token: string; account: AccountDoc | null }> {
  const { name } = platform(network);
  const account = accountId ? await Account.findOne({ _id: accountId, tenantId, network, isDemo: false }) : null;
  if (accountId && !account) throw new DraftError(`That ${name} ad account is no longer connected. Choose another one.`);
  const connection = (await Connection.findOne({ tenantId, network, isDemo: false, ...(account ? { _id: account.connectionId } : { canPublish: true, status: { $ne: 'needs_reconnect' } }) })
    .select('+sealedToken')) as ConnectionDoc | null;
  if (!connection?.canPublish) throw new DraftError(`Turn on ad creation for this ${name} login on the Ad networks page first.`);
  if (connection.status === 'needs_reconnect') throw new DraftError(connectsWithKey(network) ? `Add a new ${name} key on the Ad networks page first.` : `Reconnect this ${name} login on the Ad networks page first.`);
  return { connection, account, token: readTokens(connection).accessToken };
}

async function loginFor(d: AdDraftDoc, network: LiveNetwork): Promise<Login> {
  const id = d.targets?.[network]?.accountId;
  if (!id) throw new DraftError('Choose an ad account.');
  const { token, account } = await publishLogin(d.tenantId, network, id);
  return { token, account: account!, act: account!.externalId };
}

/** The first ad account that ads can be created in, so a platform starts with one chosen. */
export async function firstAccount(tenantId: Id, network: LiveNetwork) {
  const logins = await Connection.find({ tenantId, network, isDemo: false, canPublish: true }).select('_id');
  const account = await Account.findOne({ tenantId, connectionId: { $in: logins.map((c) => c._id) } }).sort({ name: 1 });
  return { accountId: account?._id ?? null, connectionId: account?.connectionId ?? null };
}
/** Meta, unless only ChatGPT Ads can create ads here. */
async function startWith(tenantId: Id): Promise<{ meta?: object; openai?: object }> {
  const meta = await firstAccount(tenantId, 'meta');
  const openai = meta.accountId ? null : await firstAccount(tenantId, 'openai');
  return openai?.accountId ? { openai } : { meta };
}

export const createEmptyDraft = async (tenantId: Id, createdBy: string): Promise<AdDraftDoc> =>
  AdDraft.create({ tenantId, createdBy, targets: await startWith(tenantId) });

export async function createDraftFromIdea(tenantId: Id, ideaSetId: string, n: number, createdBy: string): Promise<AdDraftDoc> {
  const set = await IdeaSet.findOne({ _id: ideaSetId, tenantId, state: 'done' });
  const idea = set?.ideas[n];
  if (!set || !idea) throw new DraftError('That idea no longer exists.');
  if (idea.status !== 'approved') throw new DraftError('Approve the idea first.');
  const targets = await startWith(tenantId);
  // An idea is written for Meta. Only text that already fits is used for ChatGPT.
  const fits = (s: string | null | undefined, max: number) => (s && s.length <= max ? s : '');
  if (targets.openai) Object.assign(targets.openai, { title: fits(idea.headline, CHATGPT_LIMITS.title), body: fits(idea.description, CHATGPT_LIMITS.body) });
  return AdDraft.create({
    tenantId, createdBy, targets, ideaSetId: set._id, ideaIndex: n, name: idea.name || 'Ad idea',
    creative: {
      // A carousel cannot be published yet, so it starts as a single picture.
      format: idea.format === 'video' ? 'video' : 'image',
      primaryText: idea.primaryText ?? '', headline: idea.headline ?? '', description: idea.description ?? '', cta: idea.cta ?? 'LEARN_MORE',
    },
  });
}

const isWebsite = (link: string) => { try { return new URL(link).protocol === 'https:'; } catch { return false; } };

const sharesText = (networks: LiveNetwork[]) => networks.some((n) => !platform(n).ownText);

/** What the text, picture and link still need, on any of these platforms. Enough for a preview. */
function creativeProblems(d: AdDraftDoc, networks: LiveNetwork[]): string[] {
  const c = d.creative!;
  const picture = !c.mediaFile ? [c.format === 'video' ? 'Add a video.' : 'Add a picture.']
    : /\.(mp4|mov)$/.test(c.mediaFile) !== (c.format === 'video') ? [c.format === 'video' ? 'This ad needs a video, not a picture.' : 'This ad needs a picture, not a video.'] : [];
  if (networks.length && !sharesText(networks)) return picture;
  const out: string[] = [];
  if (d.objective === 'traffic' && !isWebsite(d.link)) out.push('Add the website address, starting with https://.');
  if (!c.primaryText.trim()) out.push('Write the main text.');
  if (!c.headline.trim()) out.push('Write a headline.');
  for (const [field, label] of [['primaryText', 'main text'], ['headline', 'headline'], ['description', 'description']] as const) {
    if (c[field].length > DRAFT_LIMITS[field]) out.push(`Shorten the ${label} to ${DRAFT_LIMITS[field]} letters.`);
  }
  return [...out, ...picture];
}

/** With several platforms, each problem says which one it is about. */
const labelled = (d: AdDraftDoc, network: LiveNetwork, problems: string[]) => (targetsOf(d).length > 1 ? problems.map((p) => `${platform(network).name}: ${p}`) : problems);

/** Every reason the ad cannot be created yet, in plain words. Only platforms that do not have it yet are checked. */
export async function validateDraft(d: AdDraftDoc, now = new Date()): Promise<string[]> {
  const open = openTargets(d), networks = open.map(([n]) => n), shared = !open.length || sharesText(networks);
  const out = [...creativeProblems(d, networks), ...open.flatMap(([n, t]) => labelled(d, n, platform(n).check(d, t)))];
  const c = d.creative!, a = d.targeting!;
  if (!open.length) out.push('Choose at least one platform.');
  if (!d.name.trim()) out.push('Give the ad a name.');
  // Claude leaves blanks such as [course length] for facts it was not given.
  if (shared && [c.primaryText, c.headline, c.description].some((s) => /\[[^\]]+\]/.test(s))) out.push('Fill in the parts in [square brackets].');
  if (shared && !a.cities.length) out.push('Choose at least one place.');
  const inside = shared && insideOf(a.cities.map(placeOf));
  if (inside) out.push(insideText(inside));
  if (shared && a.advantageAudience && !advantageAgesOk(a.ageMin, a.ageMax)) out.push(`With Advantage+ audience, Meta takes a youngest age of ${ADVANTAGE_AGES.least} to ${ADVANTAGE_AGES.youngest} and no oldest age. Change the ages, or turn it off.`);
  const misplaced = shared && placementProblem(whereOf(a.where), d.objective);
  if (misplaced) out.push(misplaced);
  if (shared && a.ageMin > a.ageMax) out.push('The youngest age must not be above the oldest age.');

  const logins: [LiveNetwork, Target, Login][] = [];
  for (const [n, t] of open) {
    try { logins.push([n, t, await loginFor(d, n)]); } catch (e) {
      if (!(e instanceof DraftError)) throw e;
      out.push(...labelled(d, n, [e.message]));
    }
  }
  if (!logins.length) return out;
  const { timezone } = logins[0]![2].account;
  const today = todayIn(timezone, now);
  // A retry can come after the start day has passed. The ad then simply starts from now.
  if (!d.startDate) out.push('Choose a start date.');
  else if (d.startDate < today && !open.some(([, t]) => t.status === 'failed')) out.push('The start date has passed. Choose today or later.');
  const start = d.startDate > today ? d.startDate : today;
  if (d.endDate && d.endDate < start) out.push('The end date must not be before the start date.');
  else if (d.endDate && d.endDate === today) out.push('The ad must run for at least 24 hours. Choose a later end date.');

  const least = await Promise.all(logins.map(([n, , login]) => platform(n).minimumDailyBudget(login)));
  logins.forEach(([n, t, { account }], i) => {
    const min = Math.ceil(least[i]!);
    if (!(t.dailyBudget >= min)) out.push(...labelled(d, n, [`The daily budget is too low. This ad account needs at least ${formatMoney(min, account.currency)} a day.`]));
  });
  for (const tooMuch of [await overDailyLimit(d, networks, now), await overCeiling(d, networks, start, timezone, now)]) if (tooMuch) out.push(tooMuch);
  return out;
}

/** Rupees when there are any, as on the Performance page. Limits are in this currency, and other currencies are never added to it. */
export const mainCurrency = (accounts: { currency: string }[]) =>
  accounts.map((a) => a.currency).sort((a, b) => Number(b === 'INR') - Number(a === 'INR') || a.localeCompare(b))[0];

/** What these platforms together would spend in a day, counting only accounts in the main currency. */
const dailyOf = (d: AdDraftDoc, networks: LiveNetwork[], counts: (accountId: unknown) => boolean) =>
  targetsOf(d).reduce((sum, [n, t]) => sum + (networks.includes(n) && counts(t.accountId) ? t.dailyBudget : 0), 0);

/**
 * Every ad made in Puppy that could still spend counts, on every platform, paused or not: a paused ad can be turned on at any time.
 * `networks` are the platforms about to be created for this ad.
 */
export async function overDailyLimit(d: AdDraftDoc, networks: LiveNetwork[], now = new Date()): Promise<string | null> {
  const accounts = await Account.find({ tenantId: d.tenantId }).select('currency timezone');
  const main = mainCurrency(accounts), byId = new Map(accounts.map((a) => [String(a._id), a]));
  if (!main) return null;
  const limit = dailyLimitOf(settingsOf(await Tenant.findById(d.tenantId)), main);
  const asked = dailyOf(d, networks, (id) => byId.get(String(id))?.currency === main);
  if (limit === null || !asked) return null;
  let taken = 0;
  const ads = new Set<string>();
  for (const x of await AdDraft.find({ tenantId: d.tenantId, ...some({ $nin: ['draft', 'failed', null] }) }).select('targets')) {
    for (const [n, t] of targetsOf(x)) {
      const account = byId.get(String(t.accountId));
      if (isOpen(t) || t.removedAt || account?.currency !== main || (t.endsOn && t.endsOn < todayIn(account.timezone, now))) continue;
      if (x._id.equals(d._id) && networks.includes(n)) continue;
      taken += t.dailyBudget;
      ads.add(String(x._id));
    }
  }
  if (taken + asked <= limit) return null;
  const f = (n: number) => formatMoney(n, main), already = ads.delete(String(d._id)), n = ads.size;
  const who = [n ? `${n} other ${n === 1 ? 'ad' : 'ads'}` : '', already ? 'what this ad already has' : ''].filter(Boolean).join(' and ');
  return `This ad's ${f(asked)} a day is above your limit of ${f(limit)} a day for ads created in Puppy${taken ? `, because ${who} ${n + Number(already) === 1 ? 'takes' : 'take'} ${f(taken)} of it` : ''}. Lower the budget, or change the limit in Performance settings.`;
}

/** The ceiling covers a calendar month, so this ad is measured month by month, with this month's spend so far added. */
async function overCeiling(d: AdDraftDoc, networks: LiveNetwork[], start: string, timezone: string, now: Date): Promise<string | null> {
  const { monthlyBudget: ceiling } = settingsOf(await Tenant.findById(d.tenantId));
  const accounts = await Account.find({ tenantId: d.tenantId }).select('currency');
  const main = mainCurrency(accounts);
  if (!ceiling || !main) return null;
  const daily = dailyOf(d, networks, (id) => accounts.some((a) => a._id.equals(id as Id) && a.currency === main));
  if (!daily) return null;
  const f = (n: number) => formatMoney(n, main);
  let from = start;
  for (let i = 0; i < 3 && (!d.endDate || from <= d.endDate); i++) {
    const month = from.slice(0, 7);
    const last = addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
    const until = d.endDate && d.endDate < last ? d.endDate : last;
    const days = Math.round((Date.parse(until) - Date.parse(from)) / 864e5) + 1;
    const [row] = month === todayIn(timezone, now).slice(0, 7) ? await Metric.aggregate<{ s: number }>([
      { $match: { tenantId: d.tenantId, accountId: { $in: accounts.filter((a) => a.currency === main).map((a) => a._id) }, date: { $gte: `${month}-01` } } },
      { $group: { _id: null, s: { $sum: '$spendMicros' } } },
    ]) : [];
    const spent = money(row?.s ?? 0), cost = daily * days;
    if (spent + cost > ceiling) {
      return `This ad could spend ${f(cost)} in ${days} ${days === 1 ? 'day' : 'days'} of ${month}${spent ? `, on top of ${f(spent)} already spent` : ''}. That is above your monthly ceiling of ${f(ceiling)}. Lower the budget, or change the ceiling in Performance settings.`;
    }
    from = addDays(last, 1);
  }
  return null;
}

/** Saves an uploaded file's id without touching updatedAt, which approval uses to notice an edit. */
const mediaKeeper = (d: AdDraftDoc, network: LiveNetwork, t: Target): Job['keepMedia'] => async (id, value) => {
  await AdDraft.updateOne({ _id: d._id, [`targets.${network}.accountId`]: t.accountId, 'creative.mediaFile': d.creative!.mediaFile }, { [`targets.${network}.ids.${id}`]: value }, { timestamps: false });
};

/** Runs in the background after an upload. Creates no ad. Never throws: a problem is saved on the draft. */
export async function prepareMedia(draftId: Id): Promise<void> {
  const d = await AdDraft.findById(draftId);
  if (!d?.creative?.mediaFile) return;
  await Promise.all(targetsOf(d).filter(([, t]) => t.status === 'draft').map(async ([network, t]) => {
    try {
      await platform(network).prepareMedia({ d, t, login: await loginFor(d, network), keepMedia: mediaKeeper(d, network, t) });
    } catch (e) {
      await AdDraft.updateOne({ _id: d._id, [`targets.${network}.status`]: 'draft', 'creative.mediaFile': d.creative!.mediaFile }, { [`targets.${network}.error`]: await explain(e, d, network) }, { timestamps: false });
    }
  }));
}

/** The platform's own preview. */
export async function previewOf(d: AdDraftDoc, network: LiveNetwork): Promise<Frame | 'waiting' | 'preparing' | null> {
  const t = d.targets?.[network];
  if (!t) throw new DraftError('Choose this platform for the ad first.');
  const p = platform(network);
  // Its own preview starts once the ad exists. Until then the form shows an example.
  if (p.ownText && !t.ids?.adId) return null;
  if (isOpen(t)) {
    const problem = [...p.check(d, t), ...creativeProblems(d, [network])][0];
    if (problem) throw new DraftError(problem);
  }
  const preview = await p.preview(d, t, await loginFor(d, network));
  if (preview === 'waiting' && t.error) throw new DraftError(t.error);
  return preview;
}

/** Runs in the background after approval, once for each platform. Never throws: the outcome is saved on the draft for the page to show. */
export async function publishDraft(draftId: Id, network: LiveNetwork, wait: Wait = (ms) => new Promise<void>((r) => { setTimeout(r, ms); })): Promise<void> {
  const at = `targets.${network}`;
  // Claimed in one step, so a job that runs twice (for example after a restart) publishes once.
  const d = (await AdDraft.findOneAndUpdate({ _id: draftId, [`${at}.status`]: 'approved' }, { [`${at}.status`]: 'publishing', [`${at}.error`]: null }, { returnDocument: 'after' })) as AdDraftDoc | null;
  const t = d?.targets?.[network];
  if (!d || !t) return;
  const ids: Record<string, string> = { ...t.ids };
  const name = PLATFORMS[network]?.name ?? network;
  try {
    const p = platform(network);
    await p.publish({
      d, t, wait, login: await loginFor(d, network), keepMedia: mediaKeeper(d, network, t),
      once: async (id, make) => {
        if (ids[id]) return ids[id];
        const made = await make();
        await AdDraft.updateOne({ _id: d._id }, { [`${at}.ids.${id}`]: made });
        return (ids[id] = made);
      },
    });
    await AdDraft.updateOne({ _id: d._id }, { [`${at}.status`]: 'published', [`${at}.publishedAt`]: new Date() });
    await logActivity(d.tenantId, d.approvedBy ?? 'Puppy', `Approved and published the ad "${d.name}" on ${name} (paused)`);
  } catch (e) {
    let error = await explain(e, d, network);
    // After a timeout nobody knows whether the platform made it. A leftover is paused and spends nothing.
    if (e instanceof ProviderError && e.kind === 'temporary') error += ` Before you try again, check ${PLATFORMS[network]?.manager} for a paused copy.`;
    await AdDraft.updateOne({ _id: d._id }, { [`${at}.status`]: 'failed', [`${at}.error`]: error });
    await logActivity(d.tenantId, 'Puppy', `Could not publish the ad "${d.name}" on ${name}`);
  }
}

async function explain(e: unknown, d: AdDraftDoc, network: LiveNetwork): Promise<string> {
  if (e instanceof ProviderError && e.kind === 'reconnect') await markLost(d, network);
  if (e instanceof ProviderError || e instanceof DraftError) return e.message;
  console.error(`[publish] ${d._id} ${network}: ${(e as Error)?.stack ?? e}`);
  return `Something went wrong while talking to ${PLATFORMS[network]?.name ?? 'the platform'}. Try again.`;
}

async function markLost(d: AdDraftDoc, network: LiveNetwork): Promise<void> {
  const account = await Account.findOne({ _id: d.targets?.[network]?.accountId, tenantId: d.tenantId });
  if (account) await Connection.updateOne({ _id: account.connectionId, tenantId: d.tenantId }, { status: 'needs_reconnect' });
}

/** A job that died with the server would otherwise look busy for ever. */
export const failStale = (tenantId: Id) => Promise.all(LIVE_NETWORKS.map((n) => AdDraft.updateMany(
  { tenantId, [`targets.${n}.status`]: { $in: ['approved', 'publishing'] }, updatedAt: { $lt: new Date(Date.now() - STALE) } },
  { [`targets.${n}.status`]: 'failed', [`targets.${n}.error`]: `Publishing stopped before it finished. Check ${PLATFORMS[n]?.manager} for a paused copy, then try again.` },
  // Untouched, so a second platform of the same ad is still seen as old.
  { timestamps: false })));

/** Runs every hour for the newest ads. */
export async function checkReviews(tenantId: Id): Promise<void> {
  const drafts = await AdDraft.find({ tenantId, ...some({ $in: ['published', 'in_review', 'active', 'rejected'] }) }).sort({ approvedAt: -1 }).limit(100);
  const logins = new Map<string, Login | null>();
  for (const d of drafts) for (const [network, t] of targetsOf(d)) {
    const p = PLATFORMS[network], adId = t.ids?.adId, at = `targets.${network}`;
    if (!p || !adId || t.removedAt || isOpen(t) || isBusy(t)) continue;
    const key = String(t.accountId);
    try {
      if (!logins.has(key)) logins.set(key, await loginFor(d, network).catch(() => null));
      const login = logins.get(key);
      if (!login) continue;
      const said = await p.review(login, adId);
      if (said === 'removed') {
        await AdDraft.updateOne({ _id: d._id }, { [`${at}.removedAt`]: new Date() });
        await logActivity(tenantId, 'Puppy', `The ad "${d.name}" was deleted or archived at ${p.name}`);
        continue;
      }
      if (said.status === t.status && said.note === (t.reviewNote ?? null)) continue;
      await AdDraft.updateOne({ _id: d._id }, { [`${at}.status`]: said.status, [`${at}.reviewNote`]: said.note });
      if (said.status !== t.status && (said.status === 'rejected' || said.status === 'active')) {
        await logActivity(tenantId, 'Puppy', said.status === 'rejected' ? `${p.name} rejected the ad "${d.name}"` : `The ad "${d.name}" is running on ${p.name}`);
      }
    } catch (e) {
      // One unreadable ad does not hide the others. A lost or busy login is left until the next hour.
      if (e instanceof ProviderError && e.kind === 'reconnect') await markLost(d, network);
      if (!(e instanceof ProviderError) || e.kind === 'reconnect' || e.kind === 'temporary') logins.set(key, null);
      console.warn(`[publish] review of ${d._id} ${network}: ${(e as Error).message}`);
    }
  }
}

export async function removeDraft(d: AdDraftDoc): Promise<boolean> {
  if (targetsOf(d).some(([, t]) => t.status !== 'draft')) return false;
  const gone = await AdDraft.deleteOne(asRead(d));
  if (gone.deletedCount && d.creative?.mediaFile) await rm(mediaPath(d, d.creative.mediaFile), { force: true });
  return !!gone.deletedCount;
}

export function toDraftDto(d: AdDraftDoc): AdDraftDto {
  const a = d.targeting!, c = d.creative!;
  return {
    id: String(d._id), name: d.name, ideaSetId: d.ideaSetId ? String(d.ideaSetId) : null, ideaIndex: d.ideaIndex ?? null,
    objective: d.objective, link: d.link, startDate: d.startDate, endDate: d.endDate ?? null,
    targets: targetsOf(d).map(([network, t]) => ({
      network, status: t.status, accountId: t.accountId ? String(t.accountId) : null, dailyBudget: t.dailyBudget,
      pageId: t.pageId, pageName: t.pageName, leadFormId: t.leadFormId,
      title: t.title, body: t.body, link: t.link, places: t.places.map((p) => ({ id: p.id ?? '', name: p.name ?? '' })), hints: [...t.hints], goalId: t.goalId, goalName: t.goalName, bid: t.bid,
      started: !!t.ids?.campaignId, adId: t.ids?.adId ?? null, campaignId: t.ids?.campaignId ?? null, adsetId: t.ids?.adsetId ?? null, removed: !!t.removedAt, error: t.error ?? null, reviewNote: t.reviewNote ?? null,
      publishedAt: t.publishedAt?.toISOString() ?? null,
    })),
    targeting: {
      cities: a.cities.map(placeOf),
      ageMin: a.ageMin, ageMax: a.ageMax, genders: a.genders, languages: a.languages.map((l) => ({ key: l.key ?? 0, name: l.name ?? '' })), advantageAudience: a.advantageAudience, where: whereOf(a.where), who: whoOf(a.who),
    },
    creative: { format: c.format, primaryText: c.primaryText, headline: c.headline, description: c.description, cta: c.cta as IdeaCta, hasMedia: !!c.mediaFile },
    createdBy: d.createdBy, createdAt: d.createdAt.toISOString(), approvedBy: d.approvedBy ?? null, approvedAt: d.approvedAt?.toISOString() ?? null,
  };
}

export const isId = (v: unknown): v is string => typeof v === 'string' && Types.ObjectId.isValid(v) && v.length === 24;
