import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import type { CompetitorsDto, FoundPage } from '@puppy/shared';
import { env } from '../env';
import { queueCompetitors } from '../jobs/queue';
import { requireOwner, requireUser, type Session } from '../middleware/auth';
import { CompetitorAd, logActivity, Watch } from '../models';
import { ProviderError } from '../providers/types';
import { removeWatch, toAdDto, toWatchDto } from '../services/competitors';
import { searchApi } from '../services/searchapi';

export const competitors = Router();
const me = (req: Request) => req.session as Session;
const MAX_WATCHES = 30;
const SHOWN = 2000;
// One manual run every 15 minutes, because each search is paid.
const COOLDOWN = 15 * 60_000;
const KIND_NAME = { keyword: 'keyword', meta_page: 'Facebook page', google_advertiser: 'Google advertiser' } as const;

competitors.use(requireUser);

const failed = (res: Response, e: unknown) => {
  if (!(e instanceof ProviderError)) throw e;
  res.status(e.kind === 'permission' ? 409 : 502).json({ error: e.message });
};

competitors.get('/', async (req, res) => {
  const { tenantId } = me(req);
  const [watches, ads, saving] = await Promise.all([
    Watch.find({ tenantId }).sort({ createdAt: 1 }),
    CompetitorAd.find({ tenantId }).sort({ lastSeenAt: -1 }).limit(SHOWN),
    CompetitorAd.countDocuments({ tenantId, 'mediaUrls.0': { $exists: true }, mediaTriedAt: null }),
  ]);
  const last = Math.max(0, ...watches.map((w) => w.lastRunAt?.getTime() ?? 0));
  const dto: CompetitorsDto = {
    ready: !!env.key('SEARCHAPI_KEY'), canRun: Date.now() - last > COOLDOWN,
    running: watches.some((w) => !w.lastRunAt && !w.lastError), saving,
    watches: watches.map(toWatchDto), ads: ads.map((a) => toAdDto(a)),
  };
  res.json(dto);
});

competitors.get('/find', requireOwner, query('q').isString().trim().isLength({ min: 2, max: 80 }), query('kind').isIn(['meta_page', 'google_advertiser']),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'Type at least 2 letters.' });
    const q = String(req.query.q).trim();
    try {
      if (req.query.kind === 'meta_page') {
        const body = await searchApi({ engine: 'meta_ad_library_page_search', q, country: 'IN' });
        res.json((body.page_results ?? []).slice(0, 12).map((p: any): FoundPage => ({
          id: String(p.page_id), name: String(p.name ?? ''), image: typeof p.image_uri === 'string' && p.image_uri.startsWith('https://') ? p.image_uri : null,
          detail: [p.category, p.ig_username && `@${p.ig_username}`, p.likes && `${Number(p.likes).toLocaleString('en-IN')} likes`].filter(Boolean).join(' · '),
        })));
      } else {
        const body = await searchApi({ engine: 'google_ads_transparency_center_advertiser_search', q, region: 'IN', num_advertisers: '12' });
        res.json((body.advertisers ?? []).slice(0, 12).map((a: any): FoundPage => ({
          id: String(a.id), name: String(a.name ?? ''), image: null,
          detail: [a.region, a.ads_count && `about ${a.ads_count.lower ?? '?'} to ${a.ads_count.upper ?? '?'} ads`, a.is_verified && 'verified'].filter(Boolean).join(' · '),
        })));
      }
    } catch (e) { failed(res, e); }
  });

competitors.post('/watches', requireOwner,
  body('kind').isIn(['keyword', 'meta_page', 'google_advertiser']),
  body('value').isString().trim().isLength({ min: 2, max: 100 }),
  body('label').optional().isString().trim().isLength({ max: 120 }),
  body('mediaType').optional().isIn(['all', 'video', 'image']),
  body('languages').optional().isArray({ max: 3 }), body('languages.*').isIn(['en', 'te', 'hi']),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'Check what you typed and try again.' });
    const { tenantId, name } = me(req);
    const { kind, value, label = '', mediaType = 'all', languages = [] } = req.body;
    if (kind !== 'keyword' && !/^[\w-]{3,40}$/.test(value)) return void res.status(400).json({ error: 'Pick the page from the search results.' });
    if (await Watch.countDocuments({ tenantId }) >= MAX_WATCHES) return void res.status(409).json({ error: `You can follow up to ${MAX_WATCHES} items. Remove one first.` });
    if (await Watch.exists({ tenantId, kind, value, mediaType })) return void res.status(409).json({ error: 'You already follow this.' });
    const watch = await Watch.create({ tenantId, kind, value, label: label || value, mediaType, languages: kind === 'google_advertiser' ? [] : languages });
    await logActivity(tenantId, name, `Started following the ${KIND_NAME[kind as keyof typeof KIND_NAME]} "${watch.label}"`);
    await queueCompetitors(tenantId);
    res.status(201).json(toWatchDto(watch));
  });

competitors.delete('/watches/:id', requireOwner, param('id').isMongoId(), async (req: Request, res: Response) => {
  if (!validationResult(req).isEmpty()) return void res.status(404).json({ error: 'Not found.' });
  const { tenantId, name } = me(req);
  const watch = await Watch.findOne({ _id: req.params.id, tenantId });
  if (!watch) return void res.status(404).json({ error: 'Not found.' });
  await removeWatch(tenantId, watch._id);
  await logActivity(tenantId, name, `Stopped following "${watch.label}"`);
  res.json({ ok: true });
});

competitors.post('/run', requireOwner, async (req, res) => {
  const { tenantId } = me(req);
  const last = await Watch.findOne({ tenantId, lastRunAt: { $ne: null } }).sort({ lastRunAt: -1 });
  if (last?.lastRunAt && Date.now() - last.lastRunAt.getTime() < COOLDOWN) return void res.status(429).json({ error: 'Puppy searched less than 15 minutes ago. Try again a little later.' });
  if (!await Watch.exists({ tenantId })) return void res.status(400).json({ error: 'Follow a keyword or a competitor first.' });
  await queueCompetitors(tenantId);
  res.status(202).json({ ok: true });
});

competitors.get('/media/:id/:n', param('id').isMongoId(), param('n').isInt({ min: 0, max: 5 }), async (req: Request, res: Response) => {
  const ad = validationResult(req).isEmpty() ? await CompetitorAd.findOne({ _id: req.params.id, tenantId: me(req).tenantId }) : null;
  const file = ad?.media[Number(req.params.n)];
  if (!file?.file || !/^[a-f0-9]{24}-\d\.(jpg|png|webp|gif|mp4)$/.test(file.file)) return void res.status(404).end();
  res.set({ 'Cache-Control': 'private, max-age=604800', 'Content-Security-Policy': "default-src 'none'" });
  // Supports seeking in videos with range requests.
  res.sendFile(path.resolve(env.mediaDir, String(ad!.tenantId), file.file), { headers: { 'Content-Type': file.type! } }, (e) => {
    if (e && !res.headersSent) res.status(404).end();
  });
});
