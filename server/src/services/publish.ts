import { openAsBlob } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { Types } from 'mongoose';
import { dailyLimitOf, DRAFT_LIMITS, PUBLISH_CTAS, type AdDraftDto, type IdeaCta } from '@puppy/shared';
import { env } from '../env';
import { Account, AdDraft, Connection, IdeaSet, logActivity, Metric, Tenant, type AccountDoc, type AdDraftDoc, type ConnectionDoc, type Id } from '../models';
import { ProviderError } from '../providers';
import { metaPublisher, type NewCreative } from '../providers/meta-publish';
import { money } from './dashboard';
import { addDays, dayStart, todayIn } from './dates';
import { formatMoney, settingsOf } from './performance';
import { readTokens } from './sync';

/** Text that is safe to show to the owner. */
export class DraftError extends Error {}

const VIDEO_WAIT = { every: 10_000, tries: 60 };
// Longer than any upload and wait together. A job that died with the server never finishes on its own.
const STALE = 30 * 60_000;

export const mediaPath = (d: Pick<AdDraftDoc, 'tenantId'>, file: string) => path.resolve(env.mediaDir, String(d.tenantId), file);

/** The login to publish with. Only one where the owner turned on ad creation will do. */
export async function publishLogin(tenantId: Id, accountId?: Id | string | null): Promise<{ connection: ConnectionDoc; token: string; account: AccountDoc | null }> {
  const account = accountId ? await Account.findOne({ _id: accountId, tenantId, network: 'meta', isDemo: false }) : null;
  if (accountId && !account) throw new DraftError('That Meta ad account is no longer connected. Choose another one.');
  const connection = (await Connection.findOne({ tenantId, network: 'meta', isDemo: false, ...(account ? { _id: account.connectionId } : { canPublish: true, status: { $ne: 'needs_reconnect' } }) })
    .select('+sealedToken')) as ConnectionDoc | null;
  if (!connection?.canPublish) throw new DraftError('Turn on ad creation for this Meta login on the Ad networks page first.');
  if (connection.status === 'needs_reconnect') throw new DraftError('Reconnect this Meta login on the Ad networks page first.');
  return { connection, account, token: readTokens(connection).accessToken };
}

async function forAccount(d: AdDraftDoc) {
  if (!d.accountId) throw new DraftError('Choose an ad account.');
  const { token, account } = await publishLogin(d.tenantId, d.accountId);
  return { token, account: account!, act: account!.externalId };
}

/** The first Meta ad account that ads can be created in, so a new draft starts with one chosen. */
async function firstAccount(tenantId: Id) {
  const logins = await Connection.find({ tenantId, network: 'meta', isDemo: false, canPublish: true }).select('_id');
  const account = await Account.findOne({ tenantId, connectionId: { $in: logins.map((c) => c._id) } }).sort({ name: 1 });
  return { accountId: account?._id ?? null, connectionId: account?.connectionId ?? null };
}

export const createEmptyDraft = async (tenantId: Id, createdBy: string): Promise<AdDraftDoc> =>
  AdDraft.create({ tenantId, createdBy, ...(await firstAccount(tenantId)) });

export async function createDraftFromIdea(tenantId: Id, ideaSetId: string, n: number, createdBy: string): Promise<AdDraftDoc> {
  const set = await IdeaSet.findOne({ _id: ideaSetId, tenantId, state: 'done' });
  const idea = set?.ideas[n];
  if (!set || !idea) throw new DraftError('That idea no longer exists.');
  if (idea.status !== 'approved') throw new DraftError('Approve the idea first.');
  return AdDraft.create({
    tenantId, createdBy, ...(await firstAccount(tenantId)), ideaSetId: set._id, ideaIndex: n, name: idea.name || 'Ad idea',
    creative: {
      // A carousel cannot be published yet, so it starts as a single picture.
      format: idea.format === 'video' ? 'video' : 'image',
      primaryText: idea.primaryText ?? '', headline: idea.headline ?? '', description: idea.description ?? '', cta: idea.cta ?? 'LEARN_MORE',
    },
  });
}

const isWebsite = (link: string) => { try { return new URL(link).protocol === 'https:'; } catch { return false; } };

/** What the ad itself still needs. Enough for a preview. */
function creativeProblems(d: AdDraftDoc): string[] {
  const c = d.creative!, out: string[] = [];
  if (!d.pageId) out.push('Choose the Facebook Page the ad comes from.');
  if (d.objective === 'leads' ? !d.leadFormId : !isWebsite(d.link)) out.push(d.objective === 'leads' ? 'Choose a lead form.' : 'Add the website address, starting with https://.');
  if (!c.primaryText.trim()) out.push('Write the main text.');
  if (!c.headline.trim()) out.push('Write a headline.');
  for (const [field, label] of [['primaryText', 'main text'], ['headline', 'headline'], ['description', 'description']] as const) {
    if (c[field].length > DRAFT_LIMITS[field]) out.push(`Shorten the ${label} to ${DRAFT_LIMITS[field]} letters.`);
  }
  if (!PUBLISH_CTAS[d.objective].includes(c.cta as IdeaCta)) out.push('Meta does not accept this button for this kind of ad. Choose another one.');
  if (!c.mediaFile) out.push(c.format === 'video' ? 'Add a video.' : 'Add a picture.');
  else if (/\.(mp4|mov)$/.test(c.mediaFile) !== (c.format === 'video')) out.push(c.format === 'video' ? 'This ad needs a video, not a picture.' : 'This ad needs a picture, not a video.');
  return out;
}

/** Every reason the draft cannot be published yet, in plain words. Asks Meta for the account's minimum budget. */
export async function validateDraft(d: AdDraftDoc, now = new Date()): Promise<string[]> {
  const out = creativeProblems(d);
  const c = d.creative!, t = d.targeting!;
  if (!d.name.trim()) out.push('Give the ad a name.');
  // Claude leaves blanks such as [course length] for facts it was not given.
  if ([c.primaryText, c.headline, c.description].some((s) => /\[[^\]]+\]/.test(s))) out.push('Fill in the parts in [square brackets].');
  if (!t.cities.length) out.push('Choose at least one city.');
  if (t.ageMin > t.ageMax) out.push('The youngest age must not be above the oldest age.');

  let login;
  try { login = await forAccount(d); } catch (e) {
    if (!(e instanceof DraftError)) throw e;
    return [...out, e.message];
  }
  const { account, token, act } = login;
  const today = todayIn(account.timezone, now);
  // A retry can come after the start day has passed. The ad then simply starts from now.
  if (!d.startDate) out.push('Choose a start date.');
  else if (d.startDate < today && d.status !== 'failed') out.push('The start date has passed. Choose today or later.');
  const start = d.startDate > today ? d.startDate : today;
  if (d.endDate && d.endDate < start) out.push('The end date must not be before the start date.');
  else if (d.endDate && d.endDate === today) out.push('The ad must run for at least 24 hours. Choose a later end date.');

  const f = (n: number) => formatMoney(n, account.currency);
  const least = Math.ceil((await metaPublisher.minimumDailyBudget(token, act)).amount);
  if (!(d.dailyBudget >= least)) out.push(`The daily budget is too low. This ad account needs at least ${f(least)} a day.`);
  for (const tooMuch of [await overDailyLimit(d, now), await overCeiling(d, account, start, now)]) if (tooMuch) out.push(tooMuch);
  return out;
}

/** Rupees when there are any, as on the Performance page. Limits are in this currency, and other currencies are never added to it. */
const mainCurrency = (accounts: { currency: string }[]) =>
  accounts.map((a) => a.currency).sort((a, b) => Number(b === 'INR') - Number(a === 'INR') || a.localeCompare(b))[0];

/** Every ad made in Puppy that could still spend counts, paused or not: a paused ad can be turned on at any time. */
export async function overDailyLimit(d: AdDraftDoc, now = new Date()): Promise<string | null> {
  const accounts = await Account.find({ tenantId: d.tenantId }).select('currency timezone');
  const main = mainCurrency(accounts), byId = new Map(accounts.map((a) => [String(a._id), a]));
  if (!main || byId.get(String(d.accountId))?.currency !== main) return null;
  const limit = dailyLimitOf(settingsOf(await Tenant.findById(d.tenantId)), main);
  if (limit === null) return null;
  const others = (await AdDraft.find({ tenantId: d.tenantId, _id: { $ne: d._id }, removedAt: null, status: { $nin: ['draft', 'failed'] } }).select('accountId dailyBudget endDate')).filter((x) => {
    const account = byId.get(String(x.accountId));
    return account?.currency === main && (!x.endDate || x.endDate >= todayIn(account.timezone, now));
  });
  const taken = others.reduce((t, x) => t + x.dailyBudget, 0);
  if (taken + d.dailyBudget <= limit) return null;
  const f = (n: number) => formatMoney(n, main);
  return `This ad's ${f(d.dailyBudget)} a day is above your limit of ${f(limit)} a day for ads created in Puppy${taken ? `, because ${others.length} other ${others.length === 1 ? 'ad takes' : 'ads take'} ${f(taken)} of it` : ''}. Lower the budget, or change the limit in Performance settings.`;
}

/** The ceiling covers a calendar month, so this ad is measured month by month, with this month's spend so far added. */
async function overCeiling(d: AdDraftDoc, account: AccountDoc, start: string, now: Date): Promise<string | null> {
  const { monthlyBudget: ceiling } = settingsOf(await Tenant.findById(d.tenantId));
  const accounts = await Account.find({ tenantId: d.tenantId }).select('currency');
  const main = mainCurrency(accounts);
  if (!ceiling || account.currency !== main) return null;
  const f = (n: number) => formatMoney(n, account.currency);
  let from = start;
  for (let i = 0; i < 3 && (!d.endDate || from <= d.endDate); i++) {
    const month = from.slice(0, 7);
    const last = addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);
    const until = d.endDate && d.endDate < last ? d.endDate : last;
    const days = Math.round((Date.parse(until) - Date.parse(from)) / 864e5) + 1;
    const [row] = month === todayIn(account.timezone, now).slice(0, 7) ? await Metric.aggregate<{ s: number }>([
      { $match: { tenantId: d.tenantId, accountId: { $in: accounts.filter((a) => a.currency === main).map((a) => a._id) }, date: { $gte: `${month}-01` } } },
      { $group: { _id: null, s: { $sum: '$spendMicros' } } },
    ]) : [];
    const spent = money(row?.s ?? 0), cost = d.dailyBudget * days;
    if (spent + cost > ceiling) {
      return `This ad could spend ${f(cost)} in ${days} ${days === 1 ? 'day' : 'days'} of ${month}${spent ? `, on top of ${f(spent)} already spent` : ''}. That is above your monthly ceiling of ${f(ceiling)}. Lower the budget, or change the ceiling in Performance settings.`;
    }
    from = addDays(last, 1);
  }
  return null;
}

type Made = 'imageHash' | 'videoId' | 'campaignId' | 'adsetId' | 'creativeId' | 'adId';
const EVERYTHING: Made[] = ['imageHash', 'videoId', 'campaignId', 'adsetId', 'creativeId', 'adId'];
/** What a failed try already made at Meta that no longer fits after an edit, and so must be made again. */
const REMAKE: [field: RegExp, made: Made[]][] = [
  [/^accountId$/, EVERYTHING],
  [/^objective$/, ['campaignId', 'adsetId', 'creativeId', 'adId']],
  [/^pageId$/, ['adsetId', 'creativeId', 'adId']],
  [/^(dailyBudget|startDate|endDate|targeting\..+)$/, ['adsetId', 'adId']],
  [/^(leadFormId|link|creative\..+)$/, ['creativeId', 'adId']],
  [/^media$/, ['imageHash', 'videoId', 'creativeId', 'adId']],
];
/** The Mongo `$unset` for the changed fields. */
export const outdated = (changed: string[]): Record<string, ''> => Object.fromEntries(
  REMAKE.filter(([field]) => changed.some((c) => field.test(c))).flatMap(([, made]) => made.map((m) => [`metaIds.${m}`, ''])));

/** An ad can be edited until it is approved, and again after a failed try. */
export const canEdit = (d: AdDraftDoc) => d.status === 'draft' || d.status === 'failed';

/** Sends the picture or video to the media library once, and remembers it only if the draft still uses that file and account. */
async function uploadOnce(d: AdDraftDoc, token: string, act: string): Promise<{ imageHash?: string; videoId?: string }> {
  const video = d.creative!.format === 'video';
  const field = video ? 'videoId' : 'imageHash';
  const saved = d.metaIds?.[field];
  if (saved) return { [field]: saved };
  const file = d.creative!.mediaFile;
  if (!file) throw new DraftError(video ? 'Add a video.' : 'Add a picture.');
  let data: Blob;
  try { data = await openAsBlob(mediaPath(d, file)); } catch { throw new DraftError('The saved picture or video is missing. Upload it again.'); }
  const id = await (video ? metaPublisher.uploadVideo : metaPublisher.uploadImage)(token, act, { name: file, data });
  // Without touching updatedAt, which approval uses to notice an edit.
  await AdDraft.updateOne({ _id: d._id, accountId: d.accountId, 'creative.mediaFile': file }, { [`metaIds.${field}`]: id }, { timestamps: false });
  return { [field]: id };
}

/** Runs in the background after an upload. Creates no ad. Never throws: a problem is saved on the draft. */
export async function prepareMedia(draftId: Id): Promise<void> {
  const d = await AdDraft.findById(draftId);
  if (!d || d.status !== 'draft' || !d.creative?.mediaFile) return;
  try {
    const { token, act } = await forAccount(d);
    await uploadOnce(d, token, act);
  } catch (e) {
    await AdDraft.updateOne({ _id: d._id, status: 'draft', 'creative.mediaFile': d.creative.mediaFile }, { error: await explain(e, d) }, { timestamps: false });
  }
}

function creativeOf(d: AdDraftDoc, media: NewCreative['media']): NewCreative {
  const c = d.creative!;
  return {
    name: d.name, pageId: d.pageId, message: c.primaryText, headline: c.headline, description: c.description, cta: c.cta as IdeaCta, media,
    target: d.objective === 'leads' ? { kind: 'form', leadFormId: d.leadFormId } : { kind: 'link', url: d.link },
  };
}

/** Null while Meta is still preparing a video. */
async function readyMedia(token: string, up: { imageHash?: string; videoId?: string }): Promise<NewCreative['media'] | null> {
  if (up.imageHash) return { kind: 'image', imageHash: up.imageHash };
  const { state, thumbnailUrl } = await metaPublisher.videoState(token, up.videoId!);
  if (state === 'failed') throw new DraftError('Meta could not use this video. Upload another file.');
  return state === 'ready' && thumbnailUrl ? { kind: 'video', videoId: up.videoId!, thumbnailUrl } : null;
}

/** Meta's own preview. 'waiting' means the picture or video is not at Meta yet; 'preparing' means Meta is working on it. */
export async function previewOf(d: AdDraftDoc): Promise<{ url: string; width: number; height: number } | 'waiting' | 'preparing' | null> {
  if (d.metaIds?.creativeId) return metaPublisher.preview((await forAccount(d)).token, d.metaIds.creativeId);
  const problems = creativeProblems(d);
  if (problems.length) throw new DraftError(problems[0]);
  const { token, act } = await forAccount(d);
  const up = d.creative!.format === 'video' ? { videoId: d.metaIds?.videoId ?? undefined } : { imageHash: d.metaIds?.imageHash ?? undefined };
  if (!up.videoId && !up.imageHash) {
    if (d.error) throw new DraftError(d.error);
    return 'waiting';
  }
  const media = await readyMedia(token, up);
  return media ? metaPublisher.previewDraft(token, act, creativeOf(d, media)) : 'preparing';
}

/** Runs in the background after approval. Never throws: the outcome is saved on the draft for the page to show. */
export async function publishDraft(draftId: Id, wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); })): Promise<void> {
  // Claimed in one step, so a job that runs twice (for example after a restart) publishes once.
  const d = (await AdDraft.findOneAndUpdate({ _id: draftId, status: 'approved' }, { status: 'publishing', error: null }, { returnDocument: 'after' })) as AdDraftDoc | null;
  if (!d) return;
  const ids: Record<string, string | null | undefined> = { ...(d.toObject().metaIds ?? {}) };
  const once = async (field: 'campaignId' | 'adsetId' | 'creativeId' | 'adId', make: () => Promise<string>): Promise<string> => {
    if (ids[field]) return ids[field]!;
    const id = await make();
    await AdDraft.updateOne({ _id: d._id }, { [`metaIds.${field}`]: id });
    return (ids[field] = id);
  };
  try {
    const { token, account, act } = await forAccount(d);
    const up = await uploadOnce(d, token, act);
    let media = ids.creativeId ? null : await readyMedia(token, up);
    // The video is waited for first, so nothing is created around one Meta cannot use.
    for (let i = 0; !media && !ids.creativeId; i++) {
      if (i >= VIDEO_WAIT.tries) throw new DraftError('Meta is still preparing the video. Try again in a few minutes.');
      await wait(VIDEO_WAIT.every);
      media = await readyMedia(token, up);
    }
    const goal = d.objective;
    const campaignId = await once('campaignId', () => metaPublisher.createCampaign(token, act, { name: d.name, goal, specialAdCategories: [] }));
    const adSetId = await once('adsetId', () => {
      const t = d.targeting!, start = dayStart(d.startDate, account.timezone);
      return metaPublisher.createAdSet(token, act, {
        name: d.name, campaignId, goal, pageId: d.pageId, dailyBudgetMicros: Math.round(d.dailyBudget * 1e6),
        cities: t.cities.map((c) => ({ key: c.key!, radiusKm: c.radius ?? null })), ageMin: t.ageMin, ageMax: t.ageMax,
        gender: t.genders, locales: t.languages.map((l) => l.key!), advantageAudience: t.advantageAudience,
        startAt: start.getTime() > Date.now() ? start : null, endAt: d.endDate ? dayStart(addDays(d.endDate, 1), account.timezone) : null,
      });
    });
    const creativeId = await once('creativeId', () => metaPublisher.createCreative(token, act, creativeOf(d, media!)));
    await once('adId', () => metaPublisher.createAd(token, act, { name: d.name, adSetId, creativeId }));
    await AdDraft.updateOne({ _id: d._id }, { status: 'published', publishedAt: new Date() });
    await logActivity(d.tenantId, d.approvedBy ?? 'Puppy', `Approved and published the ad "${d.name}" (paused)`);
  } catch (e) {
    let error = await explain(e, d);
    // After a timeout nobody knows whether Meta made it. A leftover is paused and spends nothing.
    if (e instanceof ProviderError && e.kind === 'temporary') error += ' Before you try again, check Ads Manager for a paused copy.';
    await AdDraft.updateOne({ _id: d._id }, { status: 'failed', error });
    await logActivity(d.tenantId, 'Puppy', `Could not publish the ad "${d.name}"`);
  }
}

async function explain(e: unknown, d: AdDraftDoc): Promise<string> {
  if (e instanceof ProviderError && e.kind === 'reconnect') await markLost(d);
  if (e instanceof ProviderError || e instanceof DraftError) return e.message;
  console.error(`[publish] ${d._id}: ${(e as Error)?.stack ?? e}`);
  return 'Something went wrong while talking to Meta. Try again.';
}

async function markLost(d: Pick<AdDraftDoc, 'tenantId' | 'accountId'>): Promise<void> {
  const account = await Account.findOne({ _id: d.accountId, tenantId: d.tenantId });
  if (account) await Connection.updateOne({ _id: account.connectionId, tenantId: d.tenantId }, { status: 'needs_reconnect' });
}

/** A job that died with the server would otherwise look busy for ever. */
export const failStale = (tenantId: Id) => AdDraft.updateMany(
  { tenantId, status: { $in: ['approved', 'publishing'] }, updatedAt: { $lt: new Date(Date.now() - STALE) } },
  { status: 'failed', error: 'Publishing stopped before it finished. Check Ads Manager for a paused copy, then try again.' });

const REVIEW: Record<string, 'in_review' | 'active' | 'rejected'> = {
  PENDING_REVIEW: 'in_review', IN_PROCESS: 'in_review', DISAPPROVED: 'rejected', ACTIVE: 'active',
};

/** Runs every hour. An ad that passed review but is still paused shows as published. */
export async function checkReviews(tenantId: Id): Promise<void> {
  const drafts = await AdDraft.find({ tenantId, status: { $in: ['published', 'in_review', 'active', 'rejected'] }, removedAt: null, 'metaIds.adId': { $ne: null } }).sort({ publishedAt: -1 }).limit(100);
  const logins = new Map<string, string | null>();
  for (const d of drafts) {
    const key = String(d.accountId);
    try {
      if (!logins.has(key)) logins.set(key, await forAccount(d).then((l) => l.token, () => null));
      const token = logins.get(key);
      if (!token) continue;
      const { status: said, reasons } = await metaPublisher.reviewStatus(token, d.metaIds!.adId!);
      if (/DELETED|ARCHIVED/.test(said)) {
        await AdDraft.updateOne({ _id: d._id }, { removedAt: new Date() });
        await logActivity(tenantId, 'Puppy', `The ad "${d.name}" was deleted or archived at Meta`);
        continue;
      }
      const status = REVIEW[said] ?? 'published';
      const reviewNote = reasons.join(' ').slice(0, 1000) || null;
      if (status === d.status && reviewNote === (d.reviewNote ?? null)) continue;
      await AdDraft.updateOne({ _id: d._id }, { status, reviewNote });
      if (status !== d.status && (status === 'rejected' || status === 'active')) {
        await logActivity(tenantId, 'Puppy', status === 'rejected' ? `Meta rejected the ad "${d.name}"` : `The ad "${d.name}" is running`);
      }
    } catch (e) {
      // One unreadable ad does not hide the others. A lost or busy login is left until the next hour.
      if (e instanceof ProviderError && e.kind === 'reconnect') await markLost(d);
      if (!(e instanceof ProviderError) || e.kind === 'reconnect' || e.kind === 'temporary') logins.set(key, null);
      console.warn(`[publish] review of ${d._id}: ${(e as Error).message}`);
    }
  }
}

export async function removeDraft(d: AdDraftDoc): Promise<boolean> {
  const gone = await AdDraft.deleteOne({ _id: d._id, status: 'draft' });
  if (gone.deletedCount && d.creative?.mediaFile) await rm(mediaPath(d, d.creative.mediaFile), { force: true });
  return !!gone.deletedCount;
}

export function toDraftDto(d: AdDraftDoc): AdDraftDto {
  const t = d.targeting!, c = d.creative!;
  return {
    id: String(d._id), name: d.name, status: d.status, accountId: d.accountId ? String(d.accountId) : null,
    ideaSetId: d.ideaSetId ? String(d.ideaSetId) : null, ideaIndex: d.ideaIndex ?? null,
    pageId: d.pageId, pageName: d.pageName, objective: d.objective, leadFormId: d.leadFormId, link: d.link,
    dailyBudget: d.dailyBudget, startDate: d.startDate, endDate: d.endDate ?? null,
    targeting: {
      cities: t.cities.map((x) => ({ key: x.key ?? '', name: x.name ?? '', radius: x.radius ?? null })),
      ageMin: t.ageMin, ageMax: t.ageMax, genders: t.genders, languages: t.languages.map((l) => ({ key: l.key ?? 0, name: l.name ?? '' })), advantageAudience: t.advantageAudience,
    },
    creative: { format: c.format, primaryText: c.primaryText, headline: c.headline, description: c.description, cta: c.cta as IdeaCta, hasMedia: !!c.mediaFile },
    adId: d.metaIds?.adId ?? null, removed: !!d.removedAt, error: d.error ?? null, reviewNote: d.reviewNote ?? null,
    createdBy: d.createdBy, createdAt: d.createdAt.toISOString(), approvedBy: d.approvedBy ?? null,
    approvedAt: d.approvedAt?.toISOString() ?? null, publishedAt: d.publishedAt?.toISOString() ?? null,
  };
}

export const isId = (v: unknown): v is string => typeof v === 'string' && Types.ObjectId.isValid(v) && v.length === 24;
