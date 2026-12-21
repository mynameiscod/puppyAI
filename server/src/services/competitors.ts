import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { CompetitorAdDto, WatchDto } from '@puppy/shared';
import { env } from '../env';
import { CompetitorAd, Watch, type CompetitorAdDoc, type Id, type WatchDoc } from '../models';
import { ProviderError } from '../providers/types';
import { searchApi } from './searchapi';

/** Pages read the first time an item is searched. Each page is one paid search.
 * A competitor's page or Google account is read deeper, to get all of their ads. */
const MAX_PAGES = 3;
const COMPETITOR_PAGES = 10;
export const firstPages = (w: Pick<WatchDoc, 'kind'>) => (w.kind === 'keyword' ? MAX_PAGES : COMPETITOR_PAGES);
/** After that, one page a night of the newest ads is enough to catch new ones, and costs a third. */
const DAILY_PAGES = 1;
const MEDIA_PER_RUN = 500;
const MEDIA_TRIES = 3;
const MAX_VIDEO = 200 * 1024 * 1024;
const MAX_IMAGE = 5 * 1024 * 1024;

// Only the networks' own media servers, so a strange link cannot make the server fetch something else.
const MEDIA_HOSTS = ['fbcdn.net', 'facebook.com', 'fbsbx.com', 'googleusercontent.com', 'ggpht.com', 'googlesyndication.com', 'gstatic.com', 'ytimg.com'];
const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4' };

/** Places named in ad text. No source can filter India ads by city, so Puppy looks for the names. */
const CITIES: [string, RegExp][] = [
  ['Hyderabad', /hyderabad|ameerpet|madhapur|kukatpally|kphb|dilsukhnagar|gachibowli|hitech city|hi-tech city|secunderabad|lb nagar|begumpet|kondapur|హైదరాబాద్/i],
  ['Vijayawada', /vijayawada|బెజవాడ|విజయవాడ/i], ['Visakhapatnam', /visakhapatnam|vizag|విశాఖ/i], ['Warangal', /warangal|వరంగల్/i],
  ['Guntur', /guntur|గుంటూరు/i], ['Tirupati', /tirupati|తిరుపతి/i], ['Bengaluru', /bengaluru|bangalore/i], ['Chennai', /chennai/i],
  ['Pune', /\bpune\b/i], ['Mumbai', /mumbai/i], ['Delhi NCR', /delhi|noida|gurgaon|gurugram/i], ['Kolkata', /kolkata/i],
  ['Ahmedabad', /ahmedabad/i], ['Kochi', /kochi|cochin/i], ['Coimbatore', /coimbatore/i],
];
export const findCities = (text: string) => CITIES.filter(([, re]) => re.test(text)).map(([name]) => name);
export function findLanguage(text: string): CompetitorAdDto['language'] {
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, '');
  if (!letters) return 'other';
  const share = (re: RegExp) => (letters.match(re)?.length ?? 0) / letters.length;
  if (share(/[\u0C00-\u0C7F]/g) > 0.15) return 'te';
  if (share(/[\u0900-\u097F]/g) > 0.15) return 'hi';
  return share(/[a-z]/gi) > 0.5 ? 'en' : 'other';
}

interface Parsed {
  source: 'meta' | 'google'; externalId: string; advertiser: string; advertiserId: string; format: CompetitorAdDto['format'];
  body: string; title: string; cta: string; link: string; startDate: Date | null; endDate: Date | null; active: boolean;
  versions: number; platforms: string[]; mediaUrls: { kind: 'image' | 'video'; url: string; alt?: string }[]; sourceLink: string | null;
}
const str = (v: unknown) => (typeof v === 'string' ? v : typeof (v as any)?.text === 'string' ? (v as any).text : '');
const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);

export function parseMetaAd(a: any): Parsed | null {
  if (!a?.ad_archive_id) return null;
  const s = a.snapshot ?? {};
  const card = s.cards?.[0] ?? {};
  const video = s.videos?.[0] ?? (card.video_sd_url || card.video_hd_url ? card : null);
  const image = s.images?.[0] ?? (card.original_image_url || card.resized_image_url ? card : null);
  const shown = String(s.display_format ?? '').toUpperCase();
  const format: Parsed['format'] = video ? 'video' : shown === 'CAROUSEL' || (s.cards?.length ?? 0) > 1 ? 'carousel' : image ? 'image' : 'text';
  const mediaUrls: Parsed['mediaUrls'] = [
    // Each has a second link to try: the other video size, or the smaller picture, which often sits on another server.
    ...(video && (video.video_sd_url || video.video_hd_url) ? [{ kind: 'video' as const, url: video.video_sd_url || video.video_hd_url, alt: video.video_sd_url && video.video_hd_url ? video.video_hd_url : '' }] : []),
    ...(video?.video_preview_image_url ? [{ kind: 'image' as const, url: video.video_preview_image_url, alt: '' }]
      : image && (image.original_image_url || image.resized_image_url) ? [{ kind: 'image' as const, url: image.original_image_url || image.resized_image_url, alt: image.original_image_url && image.resized_image_url ? image.resized_image_url : '' }] : []),
  ];
  return {
    source: 'meta', externalId: String(a.ad_archive_id), advertiser: s.page_name ?? '', advertiserId: String(a.page_id ?? s.page_id ?? ''),
    format, body: str(s.body) || str(card.body), title: str(s.title) || str(card.title), cta: s.cta_text ?? card.cta_text ?? '', link: s.link_url ?? card.link_url ?? '',
    startDate: date(a.start_date), endDate: date(a.end_date), active: !!a.is_active, versions: Math.max(1, Number(a.collation_count) || 1),
    platforms: (a.publisher_platform ?? []).map((p: unknown) => String(p).toLowerCase()), mediaUrls,
    sourceLink: `https://www.facebook.com/ads/library/?id=${encodeURIComponent(String(a.ad_archive_id))}`,
  };
}

export function parseGoogleAd(a: any, now = new Date()): Parsed | null {
  if (!a?.id) return null;
  const last = date(a.last_shown_datetime);
  return {
    source: 'google', externalId: String(a.id), advertiser: a.advertiser?.name ?? '', advertiserId: String(a.advertiser?.id ?? ''),
    format: (['video', 'image', 'text'].includes(a.format) ? a.format : 'text') as Parsed['format'], body: '', title: a.target_domain ?? '', cta: '', link: a.target_domain ? `https://${a.target_domain}` : '',
    startDate: date(a.first_shown_datetime), endDate: last,
    // Google gives no on/off flag. Shown in the last two days counts as running.
    active: !!last && now.getTime() - last.getTime() < 2 * 864e5, versions: 1, platforms: [],
    mediaUrls: a.image?.link ? [{ kind: 'image' as const, url: String(a.image.link) }] : [], sourceLink: typeof a.details_link === 'string' ? a.details_link : null,
  };
}

function params(w: WatchDoc, newest: boolean): Record<string, string> {
  if (w.kind === 'google_advertiser') {
    return { engine: 'google_ads_transparency_center', advertiser_id: w.value, region: 'IN', num: '100', ...(w.mediaType !== 'all' ? { ad_format: w.mediaType } : {}) };
  }
  return {
    engine: 'meta_ad_library', country: 'IN', ad_type: 'all', active_status: 'all', sort_by: newest ? 'most_recent' : 'impressions_high_to_low',
    ...(w.kind === 'keyword' ? { q: w.value } : { page_id: w.value }),
    ...(w.mediaType !== 'all' ? { media_type: w.mediaType } : {}),
    ...(w.languages.length ? { content_languages: w.languages.join(',') } : {}),
  };
}

/** The first read takes the most-seen ads, 3 pages deep (10 for a competitor). Later reads take 1 page of the newest. */
export async function runWatch(w: WatchDoc, now = new Date(), pages = firstPages(w)): Promise<number> {
  let found = 0;
  let token = '';
  const query = params(w, pages === DAILY_PAGES);
  for (let page = 0; page < pages; page++) {
    const body = await searchApi(token ? { ...query, next_page_token: token } : query);
    const items: any[] = (w.kind === 'google_advertiser' ? body.ad_creatives : body.ads) ?? [];
    const parsed = items.map((a) => (w.kind === 'google_advertiser' ? parseGoogleAd(a, now) : parseMetaAd(a))).filter((a): a is Parsed => !!a);
    if (parsed.length) {
      await CompetitorAd.bulkWrite(parsed.map((a) => ({
        updateOne: {
          filter: { tenantId: w.tenantId, source: a.source, externalId: a.externalId },
          update: {
            $set: { ...a, language: findLanguage(`${a.body} ${a.title}`), cities: findCities(`${a.body} ${a.title} ${a.advertiser}`), lastSeenAt: now },
            $setOnInsert: { firstSeenAt: now },
            $addToSet: { watchIds: w._id },
          },
          upsert: true,
        },
      })), { ordered: false });
    }
    found += parsed.length;
    token = body.pagination?.next_page_token ?? '';
    if (!token) break;
  }
  return found;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Tries each link twice, because the networks' servers sometimes refuse a burst of downloads. */
async function fetchMedia(links: string[], dest: string, kind: 'image' | 'video') {
  for (const link of links.filter(Boolean)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const got = await downloadMedia(link, dest, kind).catch(() => null);
      if (got) return got;
      await pause(attempt ? 0 : 2000);
    }
  }
  return null;
}

export async function downloadMedia(link: string, dest: string, kind: 'image' | 'video'): Promise<{ type: string; size: number } | null> {
  let url = link;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !MEDIA_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) return null;
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(300_000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      url = new URL(next, u).href;
      continue;
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const max = kind === 'video' ? MAX_VIDEO : MAX_IMAGE;
    if (!res.ok || !res.body || !TYPES[type] || (kind === 'video') !== type.startsWith('video/') || Number(res.headers.get('content-length') ?? 0) > max) return null;
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        done(size > max ? new Error('too large') : null, chunk);
      },
    });
    const temp = `${dest}.part`;
    try {
      await pipeline(Readable.fromWeb(res.body as any), limit, createWriteStream(temp));
    } catch {
      await rm(temp, { force: true });
      return null;
    }
    if (!size) { await rm(temp, { force: true }); return null; }
    await rename(temp, dest);
    return { type, size };
  }
  return null;
}

/** Copies pictures and videos of ads that have none yet. A failed copy is tried again after 6 hours. */
/** Ads with a picture or video still to copy, tried at most 3 times, an hour apart. */
export const missingMedia = () => ({
  'mediaUrls.0': { $exists: true }, $expr: { $lt: [{ $size: '$media' }, { $size: '$mediaUrls' }] },
  mediaTries: { $not: { $gte: MEDIA_TRIES } },
  $or: [{ mediaTriedAt: null }, { mediaTriedAt: { $lt: new Date(Date.now() - 3600e3) } }],
});

export async function saveMedia(tenantId: Id): Promise<void> {
  const waiting = await CompetitorAd.find({ tenantId, ...missingMedia() }).sort({ lastSeenAt: -1 }).limit(MEDIA_PER_RUN);
  if (!waiting.length) return;
  const dir = path.resolve(env.mediaDir, String(tenantId));
  await mkdir(dir, { recursive: true });
  let next = 0;
  const worker = async () => {
    while (next < waiting.length) {
      const ad = waiting[next++]!;
      const media = ad.media.map((m) => ({ kind: m.kind, file: m.file, type: m.type, size: m.size }));
      for (const [i, m] of ad.mediaUrls.entries()) {
        const kind = m.kind === 'video' ? 'video' : 'image';
        if (media.some((x) => x.kind === kind)) continue;
        const base = `${ad._id}-${i}`;
        const got = await fetchMedia([m.url!, m.alt ?? ''], path.join(dir, base), kind);
        if (!got) continue;
        const file = `${base}.${TYPES[got.type]}`;
        await rename(path.join(dir, base), path.join(dir, file));
        media.push({ kind, file, type: got.type, size: got.size });
      }
      await CompetitorAd.updateOne({ _id: ad._id }, { media, mediaTriedAt: new Date(), $inc: { mediaTries: 1 } });
    }
  };
  await Promise.all([worker(), worker()]);
}

export async function runCompetitors(tenantId: Id): Promise<void> {
  for (const w of await Watch.find({ tenantId })) {
    try {
      await runWatch(w, new Date(), w.adsFound > 0 ? DAILY_PAGES : firstPages(w));
      await Watch.updateOne({ _id: w._id }, { lastRunAt: new Date(), lastError: null, adsFound: await CompetitorAd.countDocuments({ tenantId, watchIds: w._id }) });
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      await Watch.updateOne({ _id: w._id }, { lastRunAt: new Date(), lastError: e.message });
      // A missing or refused key fails every item the same way.
      if (e.kind === 'permission') break;
    }
  }
  await saveMedia(tenantId);
}

/** Removes the item, and every ad that only it had found, with its files. */
export async function removeWatch(tenantId: Id, watchId: Id): Promise<void> {
  await Watch.deleteOne({ _id: watchId, tenantId });
  await CompetitorAd.updateMany({ tenantId, watchIds: watchId }, { $pull: { watchIds: watchId } });
  const orphans = await CompetitorAd.find({ tenantId, watchIds: { $size: 0 } });
  for (const ad of orphans) for (const m of ad.media) await rm(path.resolve(env.mediaDir, String(tenantId), m.file!), { force: true });
  await CompetitorAd.deleteMany({ _id: { $in: orphans.map((a) => a._id) } });
}

export const toWatchDto = (w: WatchDoc): WatchDto => ({
  id: String(w._id), kind: w.kind, value: w.value, label: w.label, mediaType: w.mediaType, languages: w.languages,
  lastRunAt: w.lastRunAt?.toISOString() ?? null, lastError: w.lastError ?? null, adsFound: w.adsFound,
});

export function toAdDto(a: CompetitorAdDoc, now = new Date()): CompetitorAdDto {
  const end = a.active ? now : a.endDate;
  const media = (kind: string) => {
    const i = a.media.findIndex((m) => m.kind === kind);
    return i < 0 ? null : `/api/competitors/media/${a._id}/${i}`;
  };
  return {
    id: String(a._id), source: a.source, advertiser: a.advertiser, advertiserId: a.advertiserId, format: a.format,
    body: a.body, title: a.title, cta: a.cta, link: a.link,
    startDate: a.startDate?.toISOString() ?? null, endDate: a.endDate?.toISOString() ?? null, active: a.active,
    daysRunning: a.startDate && end ? Math.max(1, Math.round((end.getTime() - a.startDate.getTime()) / 864e5)) : null,
    versions: a.versions, platforms: a.platforms, language: a.language as CompetitorAdDto['language'], cities: a.cities,
    video: media('video'), image: media('image'), sourceLink: a.sourceLink ?? null,
    watches: a.watchIds.map(String), firstSeenAt: a.firstSeenAt.toISOString(), lastSeenAt: a.lastSeenAt.toISOString(),
  };
}
