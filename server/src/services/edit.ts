import { createHash } from 'node:crypto';
import { CHATGPT_LIMITS, type ControlLevel, type EditChanges, type EditDto } from '@puppy/shared';
import { AdDraft, AdMetric, logActivity, Metric, type AdDraftDoc, type Id } from '../models';
import { openaiPublisher } from '../providers/openai-publish';
import { ceilingWarning, locate, type Located } from './control';
import { addDays, dayStart, todayIn } from './dates';
import { formatMoney } from './performance';
import { DraftError } from './platforms';
import { overDailyLimit } from './publish';

/** Changes ads that are already on ChatGPT, including ones made outside Puppy. The other networks are not open for this yet. */
const WORD = { campaign: 'campaign', adset: 'ad group', ad: 'ad' } as const;
const NAME = { campaign: 'campaignName', adset: 'adsetName', ad: 'adName' } as const;
const units = (v: unknown) => (Number(v) > 0 ? Number(v) / 1e6 : null);
const micros = (amount: number) => Math.round(amount * 1e6);

/** How the owner sees the bid. OpenAI counts impressions one by one, people buy them by the thousand. */
function bidOf(config: any): EditDto['bid'] {
  const target = config?.target_strategy as string | undefined;
  if (target) return { amount: units(config.target_micros), kind: target === 'target_cpa' ? 'conversion' : 'click', fixed: false };
  if (config?.strategy !== 'fixed_bid') return null;
  const views = config.billing_event_type === 'impression';
  return { amount: units(Number(config.max_bid_micros) * (views ? 1000 : 1)), kind: views ? 'thousand' : 'click', fixed: true };
}

function toDto(level: ControlLevel, key: string, { account }: Located, r: any): EditDto {
  const l = r.targeting?.locations;
  const now = {
    name: String(r.name ?? ''),
    dailyBudget: level === 'campaign' ? units(r.budget?.daily_spend_limit_micros) : null, totalBudget: level === 'campaign' ? units(r.budget?.lifetime_spend_limit_micros) : null,
    endDate: level === 'campaign' && Number(r.end_time) > 0 ? todayIn(account.timezone, new Date(Number(r.end_time) * 1000 - 1000)) : null,
    places: level === 'campaign' ? [...openaiPublisher.countryPlaces(l?.countries), ...(Array.isArray(l?.include) ? l.include : []).map((p: any) => ({ id: String(p.id), name: String(p.name ?? p.id) }))] : [],
    hints: level === 'adset' ? (Array.isArray(r.context_hints) ? r.context_hints : []).map(String) : [],
    bid: level === 'adset' ? bidOf(r.bidding_config) : null,
    // A card made from a product feed fills itself in.
    card: level === 'ad' && r.creative?.type === 'chat_card'
      ? { title: String(r.creative.title ?? ''), body: String(r.creative.body ?? ''), link: String(r.creative.target_url ?? ''), pictures: Math.max(1, r.creative.images?.length ?? 1), fileId: String(r.creative.file_id ?? '') } : null,
  };
  const status = String(r.status ?? '').toLowerCase();
  const state = status === 'active' ? 'on' : status === 'paused' ? 'paused' : 'closed';
  return { level, key, account: account.name, currency: account.currency, state, rev: createHash('sha256').update(JSON.stringify(now)).digest('hex').slice(0, 16), ...now };
}

async function current(tenantId: Id, level: ControlLevel, key: string) {
  const at = await locate(tenantId, level, key, 'canPublish');
  if (at.account.network !== 'openai') throw new DraftError(`Puppy can only edit ads on ChatGPT for now. Change this one in ${at.control.manager}.`);
  const raw = await openaiPublisher.read(at.token, level, at.id);
  return { at, raw, dto: toDto(level, key, at, raw) };
}
export const readEdit = async (tenantId: Id, level: ControlLevel, key: string): Promise<EditDto> => (await current(tenantId, level, key)).dto;

/** The part of `ask` that is really different, in OpenAI's words, with a line for each change for the activity list. */
function bodyOf(level: ControlLevel, ask: EditChanges, { at, raw, dto }: Awaited<ReturnType<typeof current>>): { body: Record<string, unknown>; said: string[] } {
  const body: Record<string, unknown> = {}, said: string[] = [];
  const f = (n: number | null) => (n === null ? 'none' : formatMoney(n, at.account.currency));
  const differs = (a: unknown, b: unknown) => a !== undefined && JSON.stringify(a) !== JSON.stringify(b);
  const name = ask.name?.trim();
  if (name !== undefined && name !== dto.name) {
    if (name.length < 3) throw new DraftError('Use a name of at least 3 letters.');
    body.name = name;
    said.push(`name to "${name}"`);
  }
  if (level === 'campaign') {
    for (const [field, theirs, label] of [['dailyBudget', 'daily_spend_limit_micros', 'daily budget'], ['totalBudget', 'lifetime_spend_limit_micros', 'total budget']] as const) {
      const amount = ask[field];
      if (amount === undefined || amount === dto[field]) continue;
      // OpenAI cannot turn a daily budget back into a total one, so the kind stays as it is.
      if (dto[field] === null) throw new DraftError(`This campaign has no ${label}. Change the kind of budget in ChatGPT Ads Manager.`);
      body.budget = { [theirs]: micros(amount) };
      said.push(`${label} from ${f(dto[field])} to ${f(amount)}`);
    }
    if (differs(ask.endDate, dto.endDate)) {
      if (ask.endDate && ask.endDate < todayIn(at.account.timezone)) throw new DraftError('The last day has passed. Choose today or later.');
      body.end_time = ask.endDate ? Math.floor(dayStart(addDays(ask.endDate, 1), at.account.timezone).getTime() / 1000) : null;
      said.push(ask.endDate ? `last day to ${ask.endDate}` : 'last day to none');
    }
    if (ask.places && differs(ask.places.map((p) => p.id).sort(), dto.places.map((p) => p.id).sort())) {
      if (!ask.places.length) throw new DraftError('Choose at least one place. Without one, OpenAI shows the ads in every country it can.');
      // The whole targeting is replaced, so everything else in it is sent back as it was.
      const { locations: _, excluded_locations: not, ...rest } = raw.targeting ?? {};
      body.targeting = { ...rest, ...(not && { excluded_locations: { ...(not.countries?.length && { countries: not.countries }), ...(not.include?.length && { include: not.include.map((p: any) => ({ id: p.id })) }) } }), locations: openaiPublisher.locations(ask.places) };
      said.push(`places to ${ask.places.map((p) => p.name).join(', ').slice(0, 200)}`);
    }
  }
  if (level === 'adset') {
    if (differs(ask.hints, dto.hints)) { body.context_hints = ask.hints; said.push('topics'); }
    if (ask.bid !== undefined && ask.bid !== dto.bid?.amount) {
      if (!dto.bid) throw new DraftError('OpenAI sets the bids of this ad group itself. Change that in ChatGPT Ads Manager.');
      const { billing_event_type, target_strategy, custom_audience_bid_multipliers: extra } = raw.bidding_config;
      body.bidding_config = dto.bid.fixed
        ? { billing_event_type, max_bid_micros: Math.round(micros(ask.bid) / (dto.bid.kind === 'thousand' ? 1000 : 1)), ...(extra?.length && { custom_audience_bid_multipliers: extra }) }
        : { billing_event_type, strategy: target_strategy, target_micros: micros(ask.bid) };
      said.push(`bid from ${f(dto.bid.amount)} to ${f(ask.bid)}`);
    }
  }
  const { title, body: words, link, fileId } = ask, old = dto.card;
  if (level === 'ad' && (differs(title?.trim(), old?.title) || differs(words?.trim(), old?.body) || differs(link, old?.link) || (fileId && fileId !== old?.fileId))) {
    if (!old) throw new DraftError('This ad fills itself in from a product feed, so its text can only be changed in ChatGPT Ads Manager.');
    const card = { title: title?.trim() ?? old.title, body: words?.trim() ?? old.body, link: link ?? old.link };
    if (card.title.length < 3 || card.title.length > CHATGPT_LIMITS.title) throw new DraftError(`Use a title of 3 to ${CHATGPT_LIMITS.title} letters.`);
    if (!card.body || card.body.length > CHATGPT_LIMITS.body) throw new DraftError(`Write a text of up to ${CHATGPT_LIMITS.body} letters.`);
    if (card.link !== old.link && !/^https:\/\/[^\s/]+/.test(card.link)) throw new DraftError('Add the website address, starting with https://.');
    if (fileId && old.pictures > 1) throw new DraftError('This ad has several pictures. Change them in ChatGPT Ads Manager.');
    const c = raw.creative, image = fileId || (old.pictures > 1 ? '' : old.fileId);
    body.creative = {
      type: 'chat_card', title: card.title, body: card.body, ...(card.link && { target_url: card.link }), ...(image && { file_id: image }), ...(c.price && { price: c.price }),
      // A crop belongs to the picture it was made for.
      ...(!fileId && c.image_crop && old.pictures === 1 && { image_crop: c.image_crop }),
    };
    said.push([card.title !== old.title && 'title', card.body !== old.body && 'text', card.link !== old.link && 'website address', fileId && 'picture'].filter(Boolean).join(', '));
  }
  return { body, said };
}

/** The ad as Puppy made it, when it did. Its budget counts towards the owner's daily limit. */
const madeHere = (tenantId: Id, level: ControlLevel, { account, id }: Located) =>
  AdDraft.findOne({ tenantId, 'targets.openai.accountId': account._id, [`targets.openai.ids.${{ campaign: 'campaignId', adset: 'adsetId', ad: 'adId' }[level]}`]: id }) as Promise<AdDraftDoc | null>;

export async function saveEdit(tenantId: Id, actor: string, level: ControlLevel, key: string, rev: string, ask: EditChanges, sure: boolean): Promise<{ warning: string } | { ok: true; review: boolean }> {
  const now = await current(tenantId, level, key), { at, dto } = now;
  if (dto.state === 'closed') throw new DraftError(`This ${WORD[level]} is archived at ChatGPT Ads, so it cannot be changed.`);
  if (dto.rev !== rev) throw new DraftError(`This ${WORD[level]} was changed at ChatGPT Ads just now. Close this and open it again to see how it is.`);
  const { body, said } = bodyOf(level, ask, now);
  if (!said.length) throw new DraftError('Nothing is different yet.');
  const mine = await madeHere(tenantId, level, at), target = mine?.targets?.openai;
  const raised = ask.dailyBudget !== undefined && ask.dailyBudget > (dto.dailyBudget ?? 0);
  if (raised) {
    if (mine && target && !target.removedAt) {
      target.dailyBudget = ask.dailyBudget!;
      const over = await overDailyLimit(mine, ['openai']);
      if (over) throw new DraftError(over);
    }
    const warning = sure ? null : await ceilingWarning(tenantId, at.account, ask.dailyBudget!, new Date());
    if (warning) return { warning };
  }
  await openaiPublisher.update(at.token, level, at.id, body);
  await logActivity(tenantId, actor, `Changed the ${WORD[level]} "${dto.name}" on ChatGPT Ads: ${said.join('; ')}`);
  // The change is made. A problem noting it here must not look like a failure.
  await note(tenantId, level, at, body, ask, mine).catch((e) => console.warn(`[edit] ${level} not noted: ${(e as Error).message}`));
  return { ok: true, review: !!body.creative };
}

async function note(tenantId: Id, level: ControlLevel, { account, id }: Located, body: Record<string, unknown>, ask: EditChanges, mine: AdDraftDoc | null): Promise<void> {
  if (body.name) {
    const where = { tenantId, accountId: account._id, [{ campaign: 'campaignId', adset: 'adsetId', ad: 'adId' }[level]]: id };
    await AdMetric.updateMany(where, { [NAME[level]]: body.name });
    // Older days keep the old name, because leads that came with it are matched by it.
    if (level === 'campaign') await Metric.findOneAndUpdate(where, { campaignName: body.name }, { sort: { date: -1 } });
  }
  if (!mine) return;
  const set: Record<string, unknown> = {};
  if (body.budget && ask.dailyBudget !== undefined) set.dailyBudget = ask.dailyBudget;
  if (body.end_time !== undefined) set.endsOn = ask.endDate;
  if (body.targeting) set.places = ask.places;
  if (body.context_hints) set.hints = ask.hints;
  if (body.bidding_config) set.bid = ask.bid;
  if (body.creative) { const c = body.creative as any; Object.assign(set, { title: c.title, body: c.body, ...(c.target_url && { link: c.target_url }), status: 'in_review', reviewNote: null }); }
  if (Object.keys(set).length) await AdDraft.updateOne({ _id: mine._id }, Object.fromEntries(Object.entries(set).map(([k, v]) => [`targets.openai.${k}`, v])), { timestamps: false });
}
