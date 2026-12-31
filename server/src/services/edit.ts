import { createHash } from 'node:crypto';
import type { ControlLevel, EditChanges, EditDto, LiveNetwork } from '@puppy/shared';
import { AdDraft, AdMetric, logActivity, Metric, type AdDraftDoc, type Id } from '../models';
import { ceilingWarning, locate, type Located } from './control';
import { todayIn } from './dates';
import { metaEditor } from './editors/meta';
import { openaiEditor } from './editors/openai';
import type { Editor, Read } from './editors/types';
import { DraftError } from './platforms';
import { overDailyLimit } from './publish';

/** Changes ads that are already at an ad network, including ones made outside Puppy. */
const EDITORS: Partial<Record<LiveNetwork, Editor>> = { meta: metaEditor, openai: openaiEditor };
const NAME = { campaign: 'campaignName', adset: 'adsetName', ad: 'adName' } as const;
const ID = { campaign: 'campaignId', adset: 'adsetId', ad: 'adId' } as const;

async function current(tenantId: Id, level: ControlLevel, key: string): Promise<{ editor: Editor; read: Read; dto: EditDto }> {
  const at = await locate(tenantId, level, key, 'canPublish'), { account } = at;
  const editor = EDITORS[account.network];
  if (!editor) throw new DraftError('Puppy cannot edit ads on this network yet.');
  const { raw, now } = await editor.read(at, level);
  const rev = createHash('sha256').update(JSON.stringify([now, raw.creative?.id])).digest('hex').slice(0, 16);
  return { editor, read: { at, raw, now }, dto: { level, key, network: account.network, account: account.name, currency: account.currency, rev, ...now } };
}
export const readEdit = async (tenantId: Id, level: ControlLevel, key: string): Promise<EditDto> => (await current(tenantId, level, key)).dto;

/** The ad as Puppy made it, when it did. Its budget counts towards the owner's daily limit. */
const madeHere = (tenantId: Id, level: ControlLevel, { account, id }: Located) =>
  AdDraft.findOne({ tenantId, [`targets.${account.network}.accountId`]: account._id, [`targets.${account.network}.ids.${ID[level]}`]: id }) as Promise<AdDraftDoc | null>;

export async function saveEdit(tenantId: Id, actor: string, level: ControlLevel, key: string, rev: string, sent: EditChanges, sure: boolean): Promise<{ warning: string } | { ok: true; review: boolean }> {
  const { editor, read, dto } = await current(tenantId, level, key), { at } = read, { network } = at.account;
  const what = editor.word[level], place = at.control.name;
  if (dto.state === 'closed') throw new DraftError(`This ${what} is archived or deleted at ${place}, so it cannot be changed.`);
  if (dto.rev !== rev) throw new DraftError(`This ${what} was changed at ${place} just now. Close this and open it again to see how it is.`);

  const ask = { ...sent };
  for (const f of ['name', 'title', 'body', 'link', 'description'] as const) if (ask[f] !== undefined) ask[f] = ask[f].trim();
  if (ask.name !== undefined && ask.name.length < 3) throw new DraftError('Use a name of at least 3 letters.');
  if (ask.name === dto.name) delete ask.name;
  if (ask.endDate && ask.endDate !== dto.endDate && ask.endDate < todayIn(at.account.timezone)) throw new DraftError('The last day has passed. Choose today or later.');
  if (ask.link !== undefined && ask.link !== dto.card?.link && !/^https:\/\/[^\s/]+/.test(ask.link)) throw new DraftError('Add the website address, starting with https://.');
  const { said, review, send } = editor.plan(level, ask, read);
  if (!said.length) throw new DraftError('Nothing is different yet.');

  const mine = await madeHere(tenantId, level, at), target = mine?.targets?.[network];
  if (ask.dailyBudget !== undefined && ask.dailyBudget > (dto.dailyBudget ?? 0)) {
    if (mine && target && !target.removedAt) {
      target.dailyBudget = ask.dailyBudget;
      const over = await overDailyLimit(mine, [network]);
      if (over) throw new DraftError(over);
    }
    const warning = sure ? null : await ceilingWarning(tenantId, at.account, ask.dailyBudget, new Date());
    if (warning) return { warning };
  }
  await send();
  await logActivity(tenantId, actor, `Changed the ${what} "${dto.name}" on ${place}: ${said.join('; ')}`);
  // The change is made. A problem noting it here must not look like a failure.
  await note(tenantId, level, at, ask, review, mine).catch((e) => console.warn(`[edit] ${level} not noted: ${(e as Error).message}`));
  return { ok: true, review };
}

async function note(tenantId: Id, level: ControlLevel, { account, id }: Located, ask: EditChanges, review: boolean, mine: AdDraftDoc | null): Promise<void> {
  if (ask.name) {
    const where = { tenantId, accountId: account._id, [ID[level]]: id };
    await AdMetric.updateMany(where, { [NAME[level]]: ask.name });
    // Older days keep the old name, because leads that came with it are matched by it.
    if (level === 'campaign') await Metric.findOneAndUpdate(where, { campaignName: ask.name }, { sort: { date: -1 } });
  }
  if (!mine) return;
  // The words of a Meta ad are shared with the draft's other platforms, so those stay as they were approved.
  const own = account.network === 'openai' ? (['places', 'hints', 'bid', 'title', 'body', 'link'] as const) : [];
  const set: Record<string, unknown> = Object.fromEntries(own.filter((f) => ask[f] !== undefined).map((f) => [f, ask[f]]));
  if (ask.dailyBudget !== undefined) set.dailyBudget = ask.dailyBudget;
  if (ask.endDate !== undefined) set.endsOn = ask.endDate;
  if (review) Object.assign(set, { status: 'in_review', reviewNote: null });
  if (Object.keys(set).length) await AdDraft.updateOne({ _id: mine._id }, Object.fromEntries(Object.entries(set).map(([k, v]) => [`targets.${account.network}.${k}`, v])), { timestamps: false });
}
