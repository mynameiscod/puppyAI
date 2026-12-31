import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express, { Router, type Request, type Response } from 'express';
import { body, validationResult } from 'express-validator';
import { CHATGPT_LIMITS, DRAFT_LIMITS, IDEA_CTAS, isLiveNetwork, MAX_PINCODES, MEDIA_LIMITS, networkName, pincodesIn, type LiveNetwork, type PublishCityDto, type PublishFormDto, type PublishLanguageDto, type PublishPageDto } from '@puppy/shared';
import { queueMedia, queuePublish } from '../jobs/queue';
import { requireAdCreator, requireUser, type Session } from '../middleware/auth';
import { Account, AdDraft, logActivity, type AdDraftDoc } from '../models';
import { ProviderError } from '../providers';
import { metaPublisher } from '../providers/meta-publish';
import { openaiPublisher } from '../providers/openai-publish';
import { areaOf } from '../providers/osm';
import { isWhere, isWho, whereOf, whoOf } from '../services/audience';
import { mediaPath } from '../services/media-path';
import { isPlaceList, placeOf, PLACES_MOST } from '../services/places';
import { isHints, isPlaces } from './control';
import { DraftError, PLATFORMS } from '../services/platforms';
import { asRead, canEdit, createDraftFromIdea, createEmptyDraft, failStale, firstAccount, isId, isOpen, openTargets, overDailyLimit, platform, previewOf, publishLogin, removeDraft, toDraftDto, validateDraft } from '../services/publish';

export const drafts = Router();
export const publish = Router();
const me = (req: Request) => req.session as Session;
const MAX_OPEN = 100;
const MB = 1024 * 1024;
const MAX_IMAGE = MEDIA_LIMITS.image * MB;
const MAX_VIDEO = MEDIA_LIMITS.video * MB;
const notFound = { error: 'That draft no longer exists.' };
const notDraft = { error: 'This ad is already approved, so it cannot be changed here.' };

drafts.use(requireUser, requireAdCreator);
publish.use(requireUser, requireAdCreator);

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
  if (await AdDraft.countDocuments({ tenantId, approvedAt: null }) >= MAX_OPEN) return void res.status(409).json({ error: `Up to ${MAX_OPEN} drafts. Delete an old one first.` });
  const draft = fromIdea ? await createDraftFromIdea(tenantId, ideaSetId, n, name) : await createEmptyDraft(tenantId, name);
  await logActivity(tenantId, name, `Started the ad draft "${draft.name}"`);
  res.status(201).json(toDraftDto(draft));
}));

const text = (field: string, max: number) => body(field).optional().isString().isLength({ max });
const day = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const metaId = /^(\d{1,30})?$/;
const FIELDS = [
  'name', 'objective', 'link', 'startDate', 'endDate',
  'targeting.cities', 'targeting.ageMin', 'targeting.ageMax', 'targeting.genders', 'targeting.languages', 'targeting.advantageAudience', 'targeting.where', 'targeting.who',
  'creative.format', 'creative.primaryText', 'creative.headline', 'creative.description', 'creative.cta',
];
/** What each platform has of its own. */
const TARGET_FIELDS = ['accountId', 'dailyBudget', 'pageId', 'pageName', 'leadFormId', 'title', 'body', 'link', 'places', 'hints', 'goalId', 'goalName', 'bid'] as const;
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b ?? '');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Saves the fields that were sent. Half-finished is fine here: everything is checked together at approval. */
drafts.put('/:id',
  text('name', DRAFT_LIMITS.name),
  // Null takes a platform off the ad.
  body('targets').optional().custom((v) => isObject(v) && Object.entries(v).every(([n, t]) => isLiveNetwork(n) && (t === null || isObject(t)))),
  body('targets.*.accountId').optional().custom(isId), body('targets.*.pageId').optional().isString().matches(metaId), text('targets.*.pageName', 200),
  body('targets.*.leadFormId').optional().isString().matches(metaId), body('targets.*.dailyBudget').optional().custom((v) => Number.isInteger(v) && v >= 0 && v <= 10_000_000),
  text('targets.*.title', CHATGPT_LIMITS.title), text('targets.*.body', CHATGPT_LIMITS.body), text('targets.*.link', 1000), text('targets.*.goalName', 200),
  body('targets.*.places').optional().custom(isPlaces), body('targets.*.hints').optional().custom((v) => isHints(v) && v.every((h: string) => h.length <= CHATGPT_LIMITS.hint)),
  body('targets.*.goalId').optional().isString().matches(/^[A-Za-z0-9_-]{0,80}$/), body('targets.*.bid').optional().custom((v) => typeof v === 'number' && v >= 0 && v <= 1_000_000),
  body('objective').optional().isIn(['leads', 'traffic']), text('link', 1000),
  body('startDate').optional().isString().matches(day), body('endDate').optional().custom((v) => v === null || (typeof v === 'string' && day.test(v))),
  // Meta allows 17 to 80 km around a city.
  body('targeting.cities').optional().custom((v) => isPlaceList(v, PLACES_MOST, 17)),
  body(['targeting.ageMin', 'targeting.ageMax']).optional().custom((v) => Number.isInteger(v) && v >= 13 && v <= 65),
  body('targeting.genders').optional().isIn(['all', 'men', 'women']),
  body('targeting.languages').optional().custom((v) => Array.isArray(v) && v.length <= 50 && v.every((x) => x && Number.isInteger(x.key) && x.key > 0 && typeof x.name === 'string' && x.name.length <= 100)),
  body('targeting.where').optional().custom(isWhere), body('targeting.who').optional().custom(isWho),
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
      if (field === 'targeting.cities') value = value.map(placeOf);
      if (field === 'targeting.where') value = whereOf(value);
      if (field === 'targeting.who') value = whoOf(value);
      if (field === 'targeting.languages') value = value.map((l: any) => ({ key: l.key, name: l.name }));
      if (JSON.stringify(value) !== JSON.stringify(at(before, field))) set[field] = value;
    }
    const shared = Object.keys(set);
    const $unset: Record<string, ''> = {};
    const own: Partial<Record<LiveNetwork, string[]>> = {};
    let newAccount = false;
    for (const [n, sent] of Object.entries(req.body.targets ?? {}) as [LiveNetwork, Record<string, unknown> | null][]) {
      const old = before.targets?.[n];
      if (sent === null) {
        if (!old) continue;
        if (!isOpen(old) || old.ids?.campaignId) return void res.status(409).json({ error: `Part of this ad already exists on ${networkName(n)}, so that platform stays on it.` });
        $unset[`targets.${n}`] = '';
        continue;
      }
      if (!PLATFORMS[n]) return void res.status(400).json({ error: `Creating ads on ${networkName(n)} is coming soon.` });
      const next: Record<string, unknown> = {};
      for (const f of TARGET_FIELDS) {
        const value = f === 'places' && sent.places ? (sent.places as { id: string; name: string }[]).map(({ id, name }) => ({ id, name })) : sent[f];
        if (value !== undefined && differs(value, old?.[f])) next[f] = value;
      }
      if (old && !Object.keys(next).length) continue;
      if (old && !isOpen(old)) return void res.status(409).json({ error: `This ad already exists on ${networkName(n)}. Change it there.` });
      if (next.accountId) {
        const account = await Account.findOne({ _id: next.accountId, tenantId, network: n, isDemo: false });
        if (!account) return void res.status(400).json({ error: `Choose one of your connected ${PLATFORMS[n].name} ad accounts.` });
        next.connectionId = account.connectionId;
        newAccount = true;
      }
      if (old) {
        own[n] = Object.keys(next);
        for (const [f, value] of Object.entries(next)) set[`targets.${n}.${f}`] = value;
      } else {
        set[`targets.${n}`] = { status: 'draft', dailyBudget: 0, ...(await firstAccount(tenantId, n)), ...next };
        newAccount = true;
      }
    }
    if (!Object.keys(set).length && !Object.keys($unset).length) return void res.json(toDraftDto(draft));
    for (const [n, t] of openTargets(draft)) {
      const changed = [...shared, ...(own[n] ?? [])];
      if (`targets.${n}` in $unset || !changed.length) continue;
      for (const id of platform(n).outdated(changed)) $unset[`targets.${n}.ids.${id}`] = '';
      // An edited failure is a draft again. A problem with the picture or video stays, unless it is sent to another account.
      set[`targets.${n}.status`] = 'draft';
      if (t.status === 'failed' || own[n]?.includes('accountId')) set[`targets.${n}.error`] = null;
    }
    const saved = (await AdDraft.findOneAndUpdate(asRead(draft), { $set: set, $unset }, { returnDocument: 'after' })) as AdDraftDoc | null;
    if (!saved) return void res.status(409).json(notDraft);
    if (newAccount && saved.creative?.mediaFile) await queueMedia(saved._id);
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
    const $set: Record<string, unknown> = { 'creative.mediaFile': file, 'creative.format': format };
    const $unset: Record<string, ''> = {};
    for (const [n] of openTargets(draft)) {
      $set[`targets.${n}.status`] = 'draft';
      $set[`targets.${n}.error`] = null;
      for (const id of platform(n).outdated(['media'])) $unset[`targets.${n}.ids.${id}`] = '';
    }
    const before = (await AdDraft.findOneAndUpdate(asRead(draft), { $set, $unset })) as AdDraftDoc | null;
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

/** The picture of a draft, for the example on the form. */
drafts.get('/:id/media', async (req, res) => {
  const file = (await find(req))?.creative?.mediaFile;
  if (!file || !/\.(jpg|png)$/.test(file)) return void res.status(404).json({ error: 'This draft has no picture.' });
  res.sendFile(mediaPath({ tenantId: me(req).tenantId }, file), (e) => { if (e && !res.headersSent) res.status(404).json({ error: 'The saved picture is missing. Upload it again.' }); });
});

/** A new picture for an ad that already exists at Meta or ChatGPT. It changes nothing until the edit is saved. Here, because the web server lets large files through only for drafts. */
drafts.post('/picture', express.raw({ type: 'application/octet-stream', limit: MAX_IMAGE }), (req, res) => answer(res, async () => {
  const account = isId(req.query.account) ? await Account.findOne({ _id: req.query.account, tenantId: me(req).tenantId, isDemo: false }) : null;
  if (!account || !PLATFORMS[account.network]) throw new DraftError('That ad account is no longer connected.');
  const { token } = await publishLogin(me(req).tenantId, account.network, account._id);
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const type = data.length < 12 ? null : data.readUIntBE(0, 3) === 0xffd8ff ? 'jpg' : data.readUInt32BE(0) === 0x89504e47 ? 'png' : null;
  if (!type) throw new DraftError('Use a JPG or PNG picture.');
  const file = { name: `picture.${type}`, data: new Blob([new Uint8Array(data)], { type: type === 'png' ? 'image/png' : 'image/jpeg' }) };
  res.json({ fileId: account.network === 'meta' ? await metaPublisher.uploadImage(token, account.externalId, file) : await openaiPublisher.upload(token, file) });
}));

drafts.get('/:id/preview', (req, res) => answer(res, async () => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  const network = req.query.network ?? 'meta';
  if (!isLiveNetwork(network)) throw new DraftError('Choose a platform.');
  const preview = await previewOf(draft, network);
  if (preview === 'waiting' && draft.targets?.[network]?.status === 'draft') await queueMedia(draft._id);
  if (typeof preview === 'string') return void res.status(202).json({ preparing: true });
  if (!preview) return void res.status(404).json({ error: `${platform(network).name} has no preview for this ad.` });
  res.json(preview);
}));

/** One approval for every platform that does not have the ad yet, so it is also how to try again. Each continues where it stopped. */
drafts.post('/:id/approve', (req, res) => answer(res, async () => {
  const draft = await find(req);
  if (!draft) return void res.status(404).json(notFound);
  if (!canEdit(draft)) return void res.status(409).json({ error: 'This ad is already approved.' });
  const problems = await validateDraft(draft);
  if (problems.length) return void res.status(400).json({ error: problems[0], problems });
  const { tenantId, name } = me(req);
  const open = openTargets(draft);
  const each = (values: (t: (typeof open)[number][1]) => Record<string, unknown>) =>
    Object.fromEntries(open.flatMap(([n, t]) => Object.entries(values(t)).map(([k, v]) => [`targets.${n}.${k}`, v])));
  // What was checked is exactly what gets approved: an edit in between stops it.
  const saved = (await AdDraft.findOneAndUpdate({ ...asRead(draft), updatedAt: draft.updatedAt },
    { ...each(() => ({ status: 'approved', error: null, endsOn: draft.endDate ?? null })), approvedBy: name, approvedAt: new Date() }, { returnDocument: 'after' })) as AdDraftDoc | null;
  if (!saved) return void res.status(409).json({ error: 'This ad was changed just now. Look at it again, then approve.' });
  // Two ads approved at the same moment could each have looked fine alone. Counted again now that both are visible.
  const over = await overDailyLimit(saved, open.map(([n]) => n));
  if (over) {
    await AdDraft.updateOne(asRead(saved), { ...each((t) => ({ status: t.status, error: t.error, endsOn: t.endsOn })), approvedBy: draft.approvedBy, approvedAt: draft.approvedAt });
    throw new DraftError(over);
  }
  const where = open.map(([n]) => platform(n).name).join(', ');
  await logActivity(tenantId, name, open.some(([, t]) => t.status === 'failed') ? `Tried again to publish the ad "${draft.name}" on ${where}` : `Approved the ad "${draft.name}" for ${where}`);
  for (const [n] of open) await queuePublish(draft._id, n);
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

/** Lookups for the ChatGPT part of the form. One key opens one ad account, so `account` decides which key is used. */
const openaiLogin = (req: Request) => {
  if (!isId(req.query.account)) throw new DraftError('Choose one of your connected ChatGPT Ads accounts.');
  return publishLogin(me(req).tenantId, 'openai', req.query.account);
};

publish.get('/places', (req, res) => answer(res, async () => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) return void res.json({ places: [] });
  res.json({ places: await openaiPublisher.places((await openaiLogin(req)).token, q) });
}));

/** Several pincodes at once, for either platform, in the country of the ad account. */
publish.get('/pincodes', (req, res) => answer(res, async () => {
  const codes = pincodesIn(typeof req.query.codes === 'string' ? req.query.codes : '');
  if (!codes.length || codes.length > MAX_PINCODES) throw new DraftError(`Add up to ${MAX_PINCODES} pincodes at once.`);
  const account = isId(req.query.account) ? await Account.findOne({ _id: req.query.account, tenantId: me(req).tenantId, isDemo: false }) : null;
  if (!account || (account.network !== 'meta' && account.network !== 'openai')) throw new DraftError('Choose one of your connected ad accounts.');
  // The money of an account starts with its country: INR, USD, SGD. The euro has no one country.
  const country = account.currency.slice(0, 2);
  if (country === 'EU') throw new DraftError('Search for each pincode on its own, so you can choose its country.');
  const { token } = await publishLogin(me(req).tenantId, account.network, account._id);
  if (account.network === 'meta') {
    const cities: PublishCityDto[] = await metaPublisher.pincodes(token, country, codes), known = new Set(cities.map((c) => c.key));
    return void res.json({ cities, missing: codes.filter((c) => !known.has(`${country}:${c}`)) });
  }
  const found = await openaiPublisher.pincodes(token, country, codes), known = new Set(found.map((f) => f.code));
  res.json({ places: found.map((f) => f.place), missing: codes.filter((c) => !known.has(c)) });
}));

publish.get('/goals', (req, res) => answer(res, async () => {
  res.json({ goals: await openaiPublisher.goals((await openaiLogin(req)).token) });
}));

/** Lookups for the Meta part of the form. `account` picks the login when a workspace has several. Without it, the first one with ad creation on is used. */
const login = (req: Request) => {
  const { account } = req.query;
  if (account !== undefined && !isId(account)) throw new DraftError('Choose one of your connected Meta ad accounts.');
  return publishLogin(me(req).tenantId, 'meta', account);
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

/** For the map under the places. Null when the place is not found. A pincode comes as the code alone. */
publish.get('/area', (req, res) => answer(res, async () => {
  const { kind, country = '' } = req.query, name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  if ((kind !== 'city' && kind !== 'region' && kind !== 'zip') || !name || name.length > 200 || typeof country !== 'string' || !/^([A-Z]{2})?$/.test(country)) throw new DraftError('Choose a city, a state or a pincode.');
  res.json({ area: await areaOf({ kind, name, country: country || null }) });
}));

publish.get('/details', (req, res) => answer(res, async () => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 100) return void res.json({ details: [] });
  const account = isId(req.query.account) ? await Account.findOne({ _id: req.query.account, tenantId: me(req).tenantId, network: 'meta', isDemo: false }) : null;
  if (!account) throw new DraftError('Choose one of your connected Meta ad accounts.');
  res.json({ details: await metaPublisher.searchDetails((await login(req)).token, account.externalId, q) });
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
