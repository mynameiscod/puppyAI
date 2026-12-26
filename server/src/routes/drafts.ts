import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import { body, validationResult } from 'express-validator';
import { DRAFT_LIMITS, IDEA_CTAS, MEDIA_LIMITS, type PublishCityDto, type PublishFormDto, type PublishLanguageDto, type PublishPageDto } from '@puppy/shared';
import { queueMedia, queuePublish } from '../jobs/queue';
import { requireOwner, requireUser, type Session } from '../middleware/auth';
import { Account, AdDraft, logActivity, type AdDraftDoc } from '../models';
import { ProviderError } from '../providers';
import { metaPublisher } from '../providers/meta-publish';
import { canEdit, createDraftFromIdea, createEmptyDraft, DraftError, failStale, isId, mediaPath, outdated, overDailyLimit, previewOf, publishLogin, removeDraft, toDraftDto, validateDraft } from '../services/publish';

export const drafts = Router();
export const publish = Router();
const me = (req: Request) => req.session as Session;
const MAX_OPEN = 100;
const MB = 1024 * 1024;
const MAX_IMAGE = MEDIA_LIMITS.image * MB;
const MAX_VIDEO = MEDIA_LIMITS.video * MB;
const notFound = { error: 'That draft no longer exists.' };
const notDraft = { error: 'This ad is already approved, so it cannot be changed here.' };

drafts.use(requireUser, requireOwner);
publish.use(requireUser, requireOwner);

/** Turns the problems an owner can act on into an answer. Anything else goes to the error handler. */
async function answer(res: Response, run: () => Promise<unknown>): Promise<void> {
  try { await run(); } catch (e) {
    if (e instanceof DraftError) return void res.status(400).json({ error: e.message });
    if (e instanceof ProviderError) return void res.status(502).json({ error: e.message });
    throw e;
  }
}

const find = async (req: Request) => (isId(req.params.id) ? AdDraft.findOne({ _id: req.params.id, tenantId: me(req).tenantId }) : null) as Promise<AdDraftDoc | null>;

drafts.get('/', async (req, res) => {
  const { tenantId } = me(req);
  await failStale(tenantId);
  res.json({ drafts: (await AdDraft.find({ tenantId }).sort({ createdAt: -1 }).limit(200)).map(toDraftDto) });
});

drafts.get('/:id', async (req, res) => {
  await failStale(me(req).tenantId);
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  res.json(toDraftDto(draft));
});

drafts.post('/', (req, res) => answer(res, async () => {
  const { tenantId, name } = me(req);
  const { ideaSetId, n } = req.body ?? {};
  const fromIdea = ideaSetId !== undefined || n !== undefined;
  if (fromIdea && (!isId(ideaSetId) || !Number.isInteger(n) || n < 0 || n > 9)) throw new DraftError('That idea no longer exists.');
  if (await AdDraft.countDocuments({ tenantId, status: 'draft' }) >= MAX_OPEN) return void res.status(409).json({ error: `Up to ${MAX_OPEN} drafts. Delete an old one first.` });
  const draft = fromIdea ? await createDraftFromIdea(tenantId, ideaSetId, n, name) : await createEmptyDraft(tenantId, name);
  await logActivity(tenantId, name, `Started the ad draft "${draft.name}"`);
  res.status(201).json(toDraftDto(draft));
}));

const text = (field: string, max: number) => body(field).optional().isString().isLength({ max });
const day = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const metaId = /^(\d{1,30})?$/;
const FIELDS = [
  'name', 'accountId', 'pageId', 'pageName', 'objective', 'leadFormId', 'link', 'dailyBudget', 'startDate', 'endDate',
  'targeting.cities', 'targeting.ageMin', 'targeting.ageMax', 'targeting.genders', 'targeting.languages', 'targeting.advantageAudience',
  'creative.format', 'creative.primaryText', 'creative.headline', 'creative.description', 'creative.cta',
];

/** Saves the fields that were sent. Half-finished is fine here: everything is checked together at approval. */
drafts.put('/:id',
  text('name', DRAFT_LIMITS.name), body('accountId').optional().custom(isId), body('pageId').optional().isString().matches(metaId), text('pageName', 200),
  body('objective').optional().isIn(['leads', 'traffic']), body('leadFormId').optional().isString().matches(metaId), text('link', 1000),
  body('dailyBudget').optional().custom((v) => Number.isInteger(v) && v >= 0 && v <= 10_000_000),
  body('startDate').optional().isString().matches(day), body('endDate').optional().custom((v) => v === null || (typeof v === 'string' && day.test(v))),
  // Meta allows 17 to 80 km around a city.
  body('targeting.cities').optional().custom((v) => Array.isArray(v) && v.length <= 50 && v.every((c) => c && typeof c.key === 'string' && /^\d{1,30}$/.test(c.key)
    && typeof c.name === 'string' && c.name.length <= 200 && (c.radius === null || (Number.isInteger(c.radius) && c.radius >= 17 && c.radius <= 80)))),
  body(['targeting.ageMin', 'targeting.ageMax']).optional().custom((v) => Number.isInteger(v) && v >= 13 && v <= 65),
  body('targeting.genders').optional().isIn(['all', 'men', 'women']),
  body('targeting.languages').optional().custom((v) => Array.isArray(v) && v.length <= 50 && v.every((x) => x && Number.isInteger(x.key) && x.key > 0 && typeof x.name === 'string' && x.name.length <= 100)),
  body('targeting.advantageAudience').optional().custom((v) => typeof v === 'boolean'),
  body('creative.format').optional().isIn(['image', 'video']), body('creative.cta').optional().isIn([...IDEA_CTAS]),
  text('creative.primaryText', DRAFT_LIMITS.primaryText), text('creative.headline', DRAFT_LIMITS.headline), text('creative.description', DRAFT_LIMITS.description),
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return void res.status(400).json({ error: 'One of the boxes is not filled in correctly.', field: (errors.array()[0] as any).path });
    const draft = await find(req);
    if (!draft) return void res.status(404).json(notFound);
    if (!canEdit(draft)) return void res.status(409).json(notDraft);
    const { tenantId, name } = me(req);
    const before = draft.toObject();
    const at = (o: unknown, field: string) => field.split('.').reduce((x: any, k) => x?.[k], o);
    const set: Record<string, unknown> = {};
    for (const field of FIELDS) {
      let value = at(req.body, field) as any;
      if (value === undefined) continue;
      if (field === 'targeting.cities') value = value.map((c: any) => ({ key: c.key, name: c.name, radius: c.radius }));
      if (field === 'targeting.languages') value = value.map((l: any) => ({ key: l.key, name: l.name }));
      if (JSON.stringify(value) !== JSON.stringify(at(before, field))) set[field] = value;
    }
    if (!Object.keys(set).length) return void res.json(toDraftDto(draft));
    if (set.accountId) {
      const account = await Account.findOne({ _id: set.accountId, tenantId, network: 'meta', isDemo: false });
      if (!account) return void res.status(400).json({ error: 'Choose one of your connected Meta ad accounts.' });
      set.connectionId = account.connectionId;
    }
    const $unset = outdated(Object.keys(set));
    // An edited failure is a draft again. A problem with the picture or video stays, unless it is sent to another account.
    if (draft.status === 'failed' || set.accountId) set.error = null;
    const saved = (await AdDraft.findOneAndUpdate({ _id: draft._id, status: draft.status }, { $set: { ...set, status: 'draft' }, $unset }, { returnDocument: 'after' })) as AdDraftDoc | null;
    if (!saved) return void res.status(409).json(notDraft);
    if (set.accountId && saved.creative?.mediaFile) await queueMedia(saved._id);
    await logActivity(tenantId, name, `Changed the ad draft "${saved.name}"`);
    res.json(toDraftDto(saved));
  });

const MP4_KINDS = /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)$/;
/** Decided by the first bytes of the file, never by its name or what the browser says. */
async function typeOf(file: string): Promise<'jpg' | 'png' | 'mp4' | null> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    if (bytesRead < 12) return null;
    if (buffer.readUIntBE(0, 3) === 0xffd8ff) return 'jpg';
    if (buffer.readUInt32BE(0) === 0x89504e47) return 'png';
    // iPhone photos (HEIC) and MOV files begin the same way, so the exact kind is checked too.
    if (buffer.toString('latin1', 4, 8) === 'ftyp' && MP4_KINDS.test(buffer.toString('latin1', 8, 12))) return 'mp4';
    return null;
  } finally { await handle.close(); }
}

/** The file is the whole request body. It goes straight to disk, so a large video never fills the memory. */
drafts.post('/:id/media', async (req, res) => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  if (!canEdit(draft)) return void res.status(409).json(notDraft);
  const tooBig = { error: `Pictures can be up to ${MEDIA_LIMITS.image} MB and videos up to ${MEDIA_LIMITS.video} MB.` };
  if (Number(req.get('content-length') ?? 0) > MAX_VIDEO) return void res.status(413).set('Connection', 'close').json(tooBig);
  const base = `draft-${draft._id}-${randomBytes(6).toString('hex')}`;
  const temp = mediaPath(draft, `${base}.part`);
  await mkdir(path.dirname(temp), { recursive: true });
  try {
    let size = 0;
    await pipeline(req, new Transform({
      transform(chunk, _enc, done) { size += chunk.length; done(size > MAX_VIDEO ? new Error('too big') : null, chunk); },
    }), createWriteStream(temp));
    const type = await typeOf(temp);
    const format = type === 'mp4' ? 'video' : 'image';
    // Cleared before answering, so a refused file is gone by the time the owner hears about it.
    if (!type || (format === 'image' && size > MAX_IMAGE)) await rm(temp, { force: true });
    if (!type) return void res.status(400).json({ error: 'Use a JPG or PNG picture, or an MP4 video.' });
    if (format === 'image' && size > MAX_IMAGE) return void res.status(413).json(tooBig);
    const file = `${base}.${type}`;
    await rename(temp, mediaPath(draft, file));
    const before = (await AdDraft.findOneAndUpdate({ _id: draft._id, status: draft.status },
      { $set: { 'creative.mediaFile': file, 'creative.format': format, status: 'draft', error: null }, $unset: outdated(['media']) })) as AdDraftDoc | null;
    if (!before) {
      await rm(mediaPath(draft, file), { force: true });
      return void res.status(409).json(notDraft);
    }
    if (before.creative?.mediaFile) await rm(mediaPath(draft, before.creative.mediaFile), { force: true });
    await queueMedia(draft._id);
    const { tenantId, name } = me(req);
    await logActivity(tenantId, name, `Added a ${format === 'video' ? 'video' : 'picture'} to the ad draft "${draft.name}"`);
    res.json(toDraftDto((await AdDraft.findById(draft._id)) as AdDraftDoc));
  } catch (e) {
    // The browser closed or sent too much. There may be nobody left to answer.
    if (!req.destroyed && !req.readableAborted) throw e;
    if (!res.headersSent && !res.destroyed) res.status(400).json({ error: 'The upload did not finish. Try again.' });
  } finally { await rm(temp, { force: true }); }
});

drafts.get('/:id/preview', (req, res) => answer(res, async () => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  const preview = await previewOf(draft);
  if (preview === 'waiting' && draft.status === 'draft') await queueMedia(draft._id);
  if (typeof preview === 'string') return void res.status(202).json({ preparing: true });
  if (!preview) return void res.status(404).json({ error: 'Meta has no preview for this ad.' });
  res.json(preview);
}));

/** Also used to try again after a failure. It continues where it stopped. */
drafts.post('/:id/approve', (req, res) => answer(res, async () => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  if (draft.status !== 'draft' && draft.status !== 'failed') return void res.status(409).json({ error: 'This ad is already approved.' });
  const problems = await validateDraft(draft);
  if (problems.length) return void res.status(400).json({ error: problems[0], problems });
  const { tenantId, name } = me(req);
  // What was checked is exactly what gets approved: an edit in between stops it.
  const saved = (await AdDraft.findOneAndUpdate({ _id: draft._id, status: draft.status, updatedAt: draft.updatedAt },
    { status: 'approved', approvedBy: name, approvedAt: new Date(), error: null }, { returnDocument: 'after' })) as AdDraftDoc | null;
  if (!saved) return void res.status(409).json({ error: 'This ad was changed just now. Look at it again, then approve.' });
  // Two ads approved at the same moment could each have looked fine alone. Counted again now that both are visible.
  const over = await overDailyLimit(saved);
  if (over) {
    await AdDraft.updateOne({ _id: draft._id, status: 'approved' }, { status: draft.status, error: draft.error, approvedBy: draft.approvedBy, approvedAt: draft.approvedAt });
    throw new DraftError(over);
  }
  await logActivity(tenantId, name, draft.status === 'failed' ? `Tried again to publish the ad "${draft.name}"` : `Approved the ad "${draft.name}"`);
  await queuePublish(draft._id);
  res.status(202).json(toDraftDto(saved));
}));

drafts.delete('/:id', async (req, res) => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  if (!await removeDraft(draft)) return void res.status(409).json(notDraft);
  const { tenantId, name } = me(req);
  await logActivity(tenantId, name, `Deleted the ad draft "${draft.name}"`);
  res.json({ ok: true });
});

/** `account` picks the login when a workspace has several. Without it, the first one with ad creation on is used. */
const login = (req: Request) => {
  const { account } = req.query;
  if (account !== undefined && !isId(account)) throw new DraftError('Choose one of your connected Meta ad accounts.');
  return publishLogin(me(req).tenantId, account);
};

publish.get('/pages', (req, res) => answer(res, async () => {
  const pages = await metaPublisher.listPages((await login(req)).token);
  // The Page's own token stays on the server.
  res.json({ pages: pages.map(({ id, name }): PublishPageDto => ({ id, name })) });
}));

publish.get('/cities', (req, res) => answer(res, async () => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) return void res.json({ cities: [] });
  const cities: PublishCityDto[] = await metaPublisher.searchCities((await login(req)).token, q);
  res.json({ cities });
}));

publish.get('/languages', (req, res) => answer(res, async () => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) return void res.json({ languages: [] });
  const languages: PublishLanguageDto[] = await metaPublisher.searchLanguages((await login(req)).token, q);
  res.json({ languages });
}));

publish.get('/forms', (req, res) => answer(res, async () => {
  const page = (await metaPublisher.listPages((await login(req)).token)).find((p) => p.id === req.query.page);
  if (!page) throw new DraftError('Choose one of your Facebook Pages.');
  const forms: PublishFormDto[] = await metaPublisher.listLeadForms(page.token, page.id);
  res.json({ forms });
}));
