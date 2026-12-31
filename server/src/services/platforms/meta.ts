import { openAsBlob } from 'node:fs';
import { PUBLISH_CTAS, type IdeaCta } from '@puppy/shared';
import type { AdDraftDoc } from '../../models';
import { metaPublisher, type NewCreative } from '../../providers/meta-publish';
import { whereOf, whoOf } from '../audience';
import { addDays, dayStart } from '../dates';
import { mediaPath } from '../media-path';
import { DraftError, type AdPlatform, type Job, type Target } from './types';

const VIDEO_WAIT = { every: 10_000, tries: 60 };
const EVERYTHING = ['imageHash', 'videoId', 'campaignId', 'adsetId', 'creativeId', 'adId'];
const REMAKE: [field: RegExp, made: string[]][] = [
  [/^accountId$/, EVERYTHING],
  [/^objective$/, ['campaignId', 'adsetId', 'creativeId', 'adId']],
  [/^pageId$/, ['adsetId', 'creativeId', 'adId']],
  [/^(dailyBudget|startDate|endDate|targeting\..+)$/, ['adsetId', 'adId']],
  [/^(leadFormId|link|creative\..+)$/, ['creativeId', 'adId']],
  [/^media$/, ['imageHash', 'videoId', 'creativeId', 'adId']],
];
const REVIEW: Record<string, 'in_review' | 'active' | 'rejected'> = {
  PENDING_REVIEW: 'in_review', IN_PROCESS: 'in_review', DISAPPROVED: 'rejected', ACTIVE: 'active',
};
type Uploaded = { imageHash?: string; videoId?: string };

/** Sends the picture or video to the media library once. */
async function uploadOnce({ d, t, login, keepMedia }: Pick<Job, 'd' | 't' | 'login' | 'keepMedia'>): Promise<Uploaded> {
  const video = d.creative!.format === 'video';
  const field = video ? 'videoId' : 'imageHash';
  const saved = t.ids?.[field];
  if (saved) return { [field]: saved };
  const file = d.creative!.mediaFile;
  if (!file) throw new DraftError(video ? 'Add a video.' : 'Add a picture.');
  let data: Blob;
  try { data = await openAsBlob(mediaPath(d, file)); } catch { throw new DraftError('The saved picture or video is missing. Upload it again.'); }
  const id = await (video ? metaPublisher.uploadVideo : metaPublisher.uploadImage)(login.token, login.act, { name: file, data });
  await keepMedia(field, id);
  return { [field]: id };
}

function creativeOf(d: AdDraftDoc, t: Target, media: NewCreative['media']): NewCreative {
  const c = d.creative!;
  return {
    name: d.name, pageId: t.pageId, message: c.primaryText, headline: c.headline, description: c.description, cta: c.cta as IdeaCta, media,
    target: d.objective === 'leads' ? { kind: 'form', leadFormId: t.leadFormId } : { kind: 'link', url: d.link },
  };
}

/** Null while Meta is still preparing a video. */
async function readyMedia(token: string, up: Uploaded): Promise<NewCreative['media'] | null> {
  if (up.imageHash) return { kind: 'image', imageHash: up.imageHash };
  const { state, thumbnailUrl } = await metaPublisher.videoState(token, up.videoId!);
  if (state === 'failed') throw new DraftError('Meta could not use this video. Upload another file.');
  return state === 'ready' && thumbnailUrl ? { kind: 'video', videoId: up.videoId!, thumbnailUrl } : null;
}

export const meta: AdPlatform = {
  name: 'Meta',
  manager: 'Ads Manager',
  check(d, t) {
    const out: string[] = [];
    if (!t.pageId) out.push('Choose the Facebook Page the ad comes from.');
    if (d.objective === 'leads' && !t.leadFormId) out.push('Choose a lead form.');
    if (!PUBLISH_CTAS[d.objective].includes(d.creative!.cta as IdeaCta)) out.push('Meta does not accept this button for this kind of ad. Choose another one.');
    return out;
  },
  minimumDailyBudget: async ({ token, act }) => (await metaPublisher.minimumDailyBudget(token, act)).amount,
  async prepareMedia(job) { await uploadOnce(job); },
  async preview(d, t, { token, act }) {
    if (t.ids?.creativeId) return metaPublisher.preview(token, t.ids.creativeId);
    const up: Uploaded = d.creative!.format === 'video' ? { videoId: t.ids?.videoId } : { imageHash: t.ids?.imageHash };
    if (!up.videoId && !up.imageHash) return 'waiting';
    const media = await readyMedia(token, up);
    return media ? metaPublisher.previewDraft(token, act, creativeOf(d, t, media)) : 'preparing';
  },
  async publish(job) {
    const { d, t, login: { token, account, act }, once, wait } = job;
    const up = await uploadOnce(job);
    const done = !!t.ids?.creativeId;
    let media = done ? null : await readyMedia(token, up);
    // The video is waited for first, so nothing is created around one Meta cannot use.
    for (let i = 0; !media && !done; i++) {
      if (i >= VIDEO_WAIT.tries) throw new DraftError('Meta is still preparing the video. Try again in a few minutes.');
      await wait(VIDEO_WAIT.every);
      media = await readyMedia(token, up);
    }
    const goal = d.objective;
    const campaignId = await once('campaignId', () => metaPublisher.createCampaign(token, act, { name: d.name, goal, specialAdCategories: [] }));
    const adSetId = await once('adsetId', () => {
      const a = d.targeting!, start = dayStart(d.startDate, account.timezone);
      return metaPublisher.createAdSet(token, act, {
        name: d.name, campaignId, goal, pageId: t.pageId, dailyBudgetMicros: Math.round(t.dailyBudget * 1e6),
        cities: a.cities.map((c) => ({ key: c.key!, radiusKm: c.kind ? null : c.radius ?? null, ...(c.kind && { kind: c.kind }) })), ageMin: a.ageMin, ageMax: a.ageMax,
        gender: a.genders, locales: a.languages.map((l) => l.key!), advantageAudience: a.advantageAudience, where: whereOf(a.where), who: whoOf(a.who),
        startAt: start.getTime() > Date.now() ? start : null, endAt: d.endDate ? dayStart(addDays(d.endDate, 1), account.timezone) : null,
      });
    });
    const creativeId = await once('creativeId', () => metaPublisher.createCreative(token, act, creativeOf(d, t, media!)));
    await once('adId', () => metaPublisher.createAd(token, act, { name: d.name, adSetId, creativeId }));
  },
  async review({ token }, adId) {
    const { status, reasons } = await metaPublisher.reviewStatus(token, adId);
    if (/DELETED|ARCHIVED/.test(status)) return 'removed';
    // An ad that passed review but is still paused shows as published.
    return { status: REVIEW[status] ?? 'published', note: reasons.join(' ').slice(0, 1000) || null };
  },
  outdated: (changed) => [...new Set(REMAKE.filter(([field]) => changed.some((c) => field.test(c))).flatMap(([, made]) => made))],
};
