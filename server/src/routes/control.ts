import { Router, type Request, type Response } from 'express';
import { body, query, validationResult } from 'express-validator';
import type { ControlAction, ControlLevel } from '@puppy/shared';
import { requireAdCreator, requireUser, type Session } from '../middleware/auth';
import { Account, Connection } from '../models';
import { ProviderError } from '../providers';
import { changeControl, readControl } from '../services/control';
import { DraftError } from '../services/platforms';

/** Pausing and restarting at an ad network. Only the owner, and only while ad creation is open to them. */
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
