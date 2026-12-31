import { openAsBlob } from 'node:fs';
import { CHATGPT_LIMITS } from '@puppy/shared';
import type { AdDraftDoc } from '../../models';
import { openaiPublisher, reviewNote } from '../../providers/openai-publish';
import { addDays, dayStart } from '../dates';
import { mediaPath } from '../media-path';
import { DraftError, type AdPlatform, type Job, type Target } from './types';

const REMAKE: [field: RegExp, made: string[]][] = [
  [/^accountId$/, ['fileId', 'campaignId', 'adsetId', 'adId']],
  [/^(name|dailyBudget|startDate|endDate|places|goalId)$/, ['campaignId', 'adsetId', 'adId']],
  [/^(hints|bid)$/, ['adsetId', 'adId']],
  [/^(title|body|link)$/, ['adId']],
  [/^media$/, ['fileId', 'adId']],
];

const isWebsite = (link: string) => { try { return new URL(link).protocol === 'https:'; } catch { return false; } };
/** Its own address, or the shared one when the owner filled that in for Meta. */
const linkOf = (d: AdDraftDoc, t: Target) => t.link || (d.targets?.meta && d.objective === 'traffic' ? d.link : '');

/**
 * So the website and the CRM know which campaign a visitor came from: Puppy matches leads by the campaign's name.
 * Left alone when the owner put tags of their own in the address.
 */
const tagsFor = (name: string, link: string) => (/[?&]utm_/i.test(link) ? null : `utm_source=openai&utm_medium=paid&utm_campaign=${encodeURIComponent(name)}&utm_id={campaign_id}&utm_content={ad_id}`);

async function uploadOnce({ d, t, login, keepMedia }: Pick<Job, 'd' | 't' | 'login' | 'keepMedia'>): Promise<string | null> {
  if (d.creative!.format === 'video') return null;
  if (t.ids?.fileId) return t.ids.fileId;
  const file = d.creative!.mediaFile;
  if (!file) throw new DraftError('Add a picture.');
  let data: Blob;
  try { data = await openAsBlob(mediaPath(d, file), { type: file.endsWith('.png') ? 'image/png' : 'image/jpeg' }); } catch { throw new DraftError('The saved picture is missing. Upload it again.'); }
  const id = await openaiPublisher.upload(login.token, { name: file, data });
  await keepMedia('fileId', id);
  return id;
}

export const openai: AdPlatform = {
  name: 'ChatGPT Ads',
  manager: 'ChatGPT Ads Manager',
  ownText: true,
  check(d, t) {
    const out: string[] = [], { title, body } = CHATGPT_LIMITS;
    if (d.name.trim() && d.name.trim().length < 3) out.push('Give the ad a name of at least 3 letters.');
    if (t.title.trim().length < 3) out.push('Write a title of at least 3 letters.');
    if (!t.body.trim()) out.push('Write the text under the title.');
    if (t.title.length > title) out.push(`Shorten the title to ${title} letters.`);
    if (t.body.length > body) out.push(`Shorten the text to ${body} letters.`);
    if (/\[[^\]]+\]/.test(`${t.title} ${t.body}`)) out.push('Fill in the parts in [square brackets].');
    if (!isWebsite(linkOf(d, t))) out.push('Add the website address, starting with https://. ChatGPT ads have no lead form of their own.');
    // Without a place OpenAI would show it in every country it can.
    if (!t.places.length) out.push('Choose at least one place where the ad shows.');
    if (d.creative!.format === 'video') out.push('Puppy creates ChatGPT ads with a picture, not a video. Use a picture, or make a separate ad for it.');
    return out;
  },
  // OpenAI has a minimum for each currency but does not publish it. It answers with the amount when a budget is too low.
  minimumDailyBudget: async () => 1,
  async prepareMedia(job) { await uploadOnce(job); },
  preview: async (_d, t, { token }) => (t.ids?.adId ? openaiPublisher.preview(token, t.ids.adId) : null),
  async publish(job) {
    const { d, t, login: { token, account, act }, once } = job;
    const name = d.name.trim(), scope = `${d._id}:${act}`, link = linkOf(d, t);
    const fileId = await uploadOnce(job);
    if (!fileId) throw new DraftError('Add a picture.');
    const campaignId = await once('campaignId', () => {
      const start = dayStart(d.startDate, account.timezone);
      return openaiPublisher.createCampaign(token, scope, {
        name, dailyBudget: t.dailyBudget, places: t.places.map((p) => ({ id: p.id!, name: p.name ?? '' })), goalId: t.goalId,
        startAt: start.getTime() > Date.now() ? start : null, endAt: d.endDate ? dayStart(addDays(d.endDate, 1), account.timezone) : null, tags: tagsFor(name, link),
      });
    });
    const adGroupId = await once('adsetId', () => openaiPublisher.createAdGroup(token, scope, { campaignId, name, hints: [...t.hints], conversions: !!t.goalId, bid: t.bid }));
    await once('adId', () => openaiPublisher.createAd(token, scope, { adGroupId, name, card: { title: t.title.trim(), body: t.body.trim(), link, fileId } }));
  },
  async review({ token }, adId) {
    const r = await openaiPublisher.readAd(token, adId);
    const own = String(r.status ?? '').toLowerCase(), said = String(r.review_status ?? r.review?.status ?? '');
    if (own !== 'active' && own !== 'paused') return 'removed';
    if (said === 'rejected') return { status: 'rejected', note: reviewNote(r.review?.reason) };
    if (said === 'in_review') return { status: 'in_review', note: null };
    // Each level has its own switch, and the ad does not know about the ones above it.
    const above = (Array.isArray(r.serving_issues) ? r.serving_issues : []).some((i: any) => /^(campaign|ad_group)_not_active$/.test(String(i?.code)));
    return { status: own === 'active' && !above ? 'active' : 'published', note: null };
  },
  outdated: (changed) => [...new Set(REMAKE.filter(([field]) => changed.some((c) => field.test(c))).flatMap(([, made]) => made))],
};
