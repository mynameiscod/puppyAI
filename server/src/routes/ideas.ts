import { Router, type Request, type Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import type { IdeasDto } from '@puppy/shared';
import { env } from '../env';
import { queueIdeas } from '../jobs/queue';
import { requireOwner, requireUser, type Session } from '../middleware/auth';
import { IdeaSet, logActivity } from '../models';
import { gatherBasis, toIdeaSetDto } from '../services/ideas';

export const ideas = Router();
const me = (req: Request) => req.session as Session;
/** Each set costs real money on the owner's Anthropic account. */
export const PER_DAY = 10;
const SHOWN = 30;
// A job that died with the server never finishes on its own.
const STALE = 15 * 60_000;

ideas.use(requireUser);

const usedToday = (tenantId: Session['tenantId']) => IdeaSet.countDocuments({ tenantId, createdAt: { $gt: new Date(Date.now() - 86_400_000) } });

ideas.get('/', async (req, res) => {
  const { tenantId } = me(req);
  await IdeaSet.updateMany({ tenantId, state: 'writing', createdAt: { $lt: new Date(Date.now() - STALE) } },
    { state: 'failed', error: 'Writing took too long and was stopped. Try again.' });
  const [sets, used, basis] = await Promise.all([
    IdeaSet.find({ tenantId }).sort({ createdAt: -1 }).limit(SHOWN),
    usedToday(tenantId),
    // Polling while Claude writes skips the heavier read of what Claude is given.
    req.query.basis === '0' ? null : gatherBasis(tenantId),
  ]);
  const dto: IdeasDto = {
    ready: !!env.key('ANTHROPIC_API_KEY'), left: Math.max(0, PER_DAY - used), perDay: PER_DAY,
    basis: basis?.counts ?? null, sets: sets.map(toIdeaSetDto),
  };
  res.json(dto);
});

ideas.post('/', requireOwner,
  body('product').isString().trim().isLength({ min: 2, max: 200 }),
  body('offer').optional().isString().trim().isLength({ max: 1500 }),
  body('city').optional().isString().trim().isLength({ max: 150 }),
  body('language').isIn(['en', 'te', 'hi', 'mixed']),
  body('notes').optional().isString().trim().isLength({ max: 3000 }),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'Check the brief: say what you are promoting, and keep each box within its letter limit.' });
    const { tenantId, name } = me(req);
    if (!env.key('ANTHROPIC_API_KEY')) return void res.status(409).json({ error: 'AI ideas are not set up yet. Add the Anthropic key on the Setup page.' });
    if (await IdeaSet.exists({ tenantId, state: 'writing' })) return void res.status(409).json({ error: 'Claude is still writing the last ideas. Wait for them first.' });
    if (await usedToday(tenantId) >= PER_DAY) return void res.status(429).json({ error: `You can ask for ${PER_DAY} sets of ideas a day. Try again tomorrow.` });
    const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').trim() : '');
    const brief = { product: clean(req.body.product), offer: clean(req.body.offer), city: clean(req.body.city), language: req.body.language, notes: clean(req.body.notes) };
    const set = await IdeaSet.create({ tenantId, brief, createdBy: name });
    await logActivity(tenantId, name, `Asked Claude for ad ideas for "${brief.product}"`);
    await queueIdeas(set._id);
    res.status(202).json(toIdeaSetDto(set));
  });

ideas.patch('/:id/:n', requireOwner, param('id').isMongoId(), param('n').isInt({ min: 0, max: 9 }), body('status').isIn(['new', 'approved', 'rejected']),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'Not found.' });
    const { tenantId, name } = me(req);
    const n = Number(req.params.n);
    const set = await IdeaSet.findOne({ _id: req.params.id, tenantId, state: 'done' });
    const idea = set?.ideas[n];
    if (!set || !idea) return void res.status(404).json({ error: 'Not found.' });
    await IdeaSet.updateOne({ _id: set._id }, { $set: { [`ideas.${n}.status`]: req.body.status } });
    if (req.body.status !== 'new') await logActivity(tenantId, name, `${req.body.status === 'approved' ? 'Approved' : 'Rejected'} the ad idea "${idea.name}"`);
    res.json({ ok: true });
  });
