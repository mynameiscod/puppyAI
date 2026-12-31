import { Router, type Request, type Response } from 'express';
import { body, query, validationResult } from 'express-validator';
import { CHATGPT_LIMITS, type ControlAction, type ControlLevel, type EditChanges } from '@puppy/shared';
import { requireAdCreator, requireUser, type Session } from '../middleware/auth';
import { Account, Connection } from '../models';
import { ProviderError } from '../providers';
import { isWhere, isWho, whereOf, whoOf } from '../services/audience';
import { changeControl, readControl } from '../services/control';
import { readEdit, saveEdit } from '../services/edit';
import { isPlaceList, placeOf, PLACES_MOST } from '../services/places';
import { DraftError } from '../services/platforms';

/** Pausing, restarting and editing at an ad network. Only the owner, and only while ad creation is open to them. */
export const control = Router();
control.use(requireUser, requireAdCreator);

const me = (req: Request) => req.session as Session;
const LEVELS = ['campaign', 'adset', 'ad'];
// Meta's ids are digits. ChatGPT Ads' look like cmpn_123.
const KEY = /^[a-f0-9]{24}:[A-Za-z0-9_-]{1,80}$/;

async function answer(req: Request, res: Response, key: string, run: () => Promise<unknown>): Promise<void> {
  if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'That request is not valid.' });
  try { res.set('Cache-Control', 'no-store').json(await run()); } catch (e) {
    if (e instanceof DraftError) return void res.status(400).json({ error: e.message });
    if (!(e instanceof ProviderError)) throw e;
    if (e.kind === 'reconnect') {
      const account = await Account.findOne({ _id: key.split(':')[0], tenantId: me(req).tenantId });
      if (account) await Connection.updateOne({ _id: account.connectionId }, { status: 'needs_reconnect' });
    }
    res.status(502).json({ error: e.message });
  }
}

control.get('/', query('level').isIn(LEVELS), query('key').isString().matches(KEY), (req: Request, res: Response) => {
  const { level, key } = req.query as { level: ControlLevel; key: string };
  return answer(req, res, String(key), () => readControl(me(req).tenantId, level, key));
});

control.post('/', body('level').isString().isIn(LEVELS), body('key').isString().matches(KEY), body('action').isString().isIn(['pause', 'restart']), (req: Request, res: Response) => {
  const { level, key, action } = req.body as { level: ControlLevel; key: string; action: ControlAction };
  return answer(req, res, String(key), () => changeControl(me(req).tenantId, me(req).name, level, key, action));
});

control.get('/edit', query('level').isIn(LEVELS), query('key').isString().matches(KEY), (req: Request, res: Response) => {
  const { level, key } = req.query as { level: ControlLevel; key: string };
  return answer(req, res, String(key), () => readEdit(me(req).tenantId, level, key));
});

const text = (field: string, max: number) => body(`changes.${field}`).optional().isString().isLength({ max });
const amount = (field: string, least: number) => body(`changes.${field}`).optional().custom((v) => typeof v === 'number' && Number.isFinite(v) && v >= least && v <= 10_000_000);
export const isPlaces = (v: unknown): boolean => Array.isArray(v) && v.length <= CHATGPT_LIMITS.places
  && v.every((p) => p && typeof p.id === 'string' && /^(\d{1,20}|country:[A-Z]{2})$/.test(p.id) && typeof p.name === 'string' && p.name.length <= 200);
export const isHints = (v: unknown, most: number = CHATGPT_LIMITS.hints): boolean => Array.isArray(v) && v.length <= most && v.every((h) => typeof h === 'string' && h.trim() && h.length <= 1000);
const FIELDS = ['name', 'dailyBudget', 'totalBudget', 'endDate', 'places', 'hints', 'bid', 'cities', 'ages', 'genders', 'where', 'who', 'title', 'body', 'link', 'description', 'cta', 'fileId'] as const;

control.put('/edit', body('level').isString().isIn(LEVELS), body('key').isString().matches(KEY), body('rev').isString().matches(/^[a-f0-9]{16}$/), body('sure').optional().isBoolean({ strict: true }),
  text('name', 200), amount('dailyBudget', 1), amount('totalBudget', 1), amount('bid', 0.01), text('title', 1000), text('body', 10_000), text('link', 2048), text('description', 1000),
  body('changes.cta').optional().isString().matches(/^[A-Z_]{1,40}$/), body('changes.genders').optional().isIn(['all', 'men', 'women']),
  body('changes.ages').optional().custom((v) => [v?.min, v?.max].every((n) => Number.isInteger(n) && n >= 13 && n <= 65)),
  body('changes.where').optional().custom(isWhere), body('changes.who').optional().custom(isWho),
  body('changes.cities').optional().custom((v) => isPlaceList(v, PLACES_MOST, 1)),
  body('changes.endDate').optional().custom((v) => v === null || (typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v))),
  // A list made at OpenAI can be longer than one started here.
  body('changes.places').optional().custom((v) => Array.isArray(v) && v.length <= 2500 && Array.from({ length: Math.ceil(v.length / CHATGPT_LIMITS.places) }, (_, i) => v.slice(i * CHATGPT_LIMITS.places, (i + 1) * CHATGPT_LIMITS.places)).every(isPlaces)),
  body('changes.hints').optional().custom((v) => isHints(v, 2000)), body('changes.fileId').optional().isString().matches(/^[A-Za-z0-9_-]{1,100}$/),
  (req: Request, res: Response) => {
    const { level, key, rev, sure } = req.body as { level: ControlLevel; key: string; rev: string; sure?: boolean };
    const sent = req.body.changes ?? {};
    if (sent.ages) sent.ages = { min: sent.ages.min, max: sent.ages.max };
    if (sent.where) sent.where = whereOf(sent.where);
    if (sent.who) sent.who = whoOf(sent.who);
    if (sent.cities) sent.cities = sent.cities.map(placeOf);
    const changes = Object.fromEntries(FIELDS.filter((f) => sent[f] !== undefined).map((f) => [f, sent[f]])) as EditChanges;
    return answer(req, res, String(key), () => saveEdit(me(req).tenantId, me(req).name, level, key, rev, changes, sure === true));
  });
