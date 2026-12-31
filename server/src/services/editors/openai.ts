import { CHATGPT_LIMITS, type EditDto } from '@puppy/shared';
import { openaiPublisher } from '../../providers/openai-publish';
import { addDays, dayStart, todayIn } from '../dates';
import { formatMoney } from '../performance';
import { DraftError } from '../platforms';
import { differs, NOTHING, type Editor, type Now } from './types';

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

export const openaiEditor: Editor = {
  word: { campaign: 'campaign', adset: 'ad group', ad: 'ad' },

  async read({ token, id, account }, level) {
    const r = await openaiPublisher.read(token, level, id), l = r.targeting?.locations;
    const status = String(r.status ?? '').toLowerCase();
    const now: Now = { ...NOTHING, state: status === 'active' ? 'on' : status === 'paused' ? 'paused' : 'closed', name: String(r.name ?? '') };
    if (level === 'campaign') Object.assign(now, {
      dailyBudget: units(r.budget?.daily_spend_limit_micros), totalBudget: units(r.budget?.lifetime_spend_limit_micros), ends: true,
      endDate: Number(r.end_time) > 0 ? todayIn(account.timezone, new Date(Number(r.end_time) * 1000 - 1000)) : null,
      places: [...openaiPublisher.countryPlaces(l?.countries), ...(Array.isArray(l?.include) ? l.include : []).map((p: any) => ({ id: String(p.id), name: String(p.name ?? p.id) }))],
    } satisfies Partial<Now>);
    if (level === 'adset') {
      now.hints = (Array.isArray(r.context_hints) ? r.context_hints : []).map(String);
      now.bid = bidOf(r.bidding_config);
      if (!now.bid) now.note = 'OpenAI sets the bids of this ad group itself, to get the most from the daily budget.';
    }
    if (level === 'ad') {
      const c = r.creative, pictures = Math.max(1, c?.images?.length ?? 1);
      // A card made from a product feed fills itself in.
      if (c?.type === 'chat_card') now.card = {
        title: String(c.title ?? ''), body: String(c.body ?? ''), link: String(c.target_url ?? ''), description: null, cta: null, ctas: [],
        fileId: String(c.file_id ?? ''), canPicture: pictures === 1, limits: { title: CHATGPT_LIMITS.title, body: CHATGPT_LIMITS.body },
      };
      now.note = !now.card ? 'This ad fills itself in from a product feed. Its text and picture can be changed in ChatGPT Ads Manager.'
        : pictures > 1 ? `This ad has ${pictures} pictures. They can be changed in ChatGPT Ads Manager.` : null;
    }
    return { raw: r, now };
  },

  plan(level, ask, { at, raw, now }) {
    const body: Record<string, unknown> = {}, said: string[] = [];
    const f = (n: number | null) => (n === null ? 'none' : formatMoney(n, at.account.currency));
    if (ask.name) { body.name = ask.name; said.push(`name to "${ask.name}"`); }
    for (const [field, theirs, label] of [['dailyBudget', 'daily_spend_limit_micros', 'daily budget'], ['totalBudget', 'lifetime_spend_limit_micros', 'total budget']] as const) {
      const amount = ask[field];
      if (amount === undefined || amount === now[field]) continue;
      // OpenAI cannot turn a daily budget back into a total one, so the kind stays as it is.
      if (now[field] === null) throw new DraftError(`This campaign has no ${label}. Change the kind of budget in ChatGPT Ads Manager.`);
      body.budget = { [theirs]: micros(amount) };
      said.push(`${label} from ${f(now[field])} to ${f(amount)}`);
    }
    if (now.ends && differs(ask.endDate, now.endDate)) {
      body.end_time = ask.endDate ? Math.floor(dayStart(addDays(ask.endDate, 1), at.account.timezone).getTime() / 1000) : null;
      said.push(`last day to ${ask.endDate ?? 'none'}`);
    }
    if (now.places && ask.places && differs(ask.places.map((p) => p.id).sort(), now.places.map((p) => p.id).sort())) {
      if (!ask.places.length) throw new DraftError('Choose at least one place. Without one, OpenAI shows the ads in every country it can.');
      // The whole targeting is replaced, so everything else in it is sent back as it was.
      const { locations: _, excluded_locations: not, ...rest } = raw.targeting ?? {};
      body.targeting = { ...rest, ...(not && { excluded_locations: { ...(not.countries?.length && { countries: not.countries }), ...(not.include?.length && { include: not.include.map((p: any) => ({ id: p.id })) }) } }), locations: openaiPublisher.locations(ask.places) };
      said.push(`places to ${ask.places.map((p) => p.name).join(', ').slice(0, 200)}`);
    }
    if (now.hints && differs(ask.hints, now.hints)) { body.context_hints = ask.hints; said.push('topics'); }
    if (level === 'adset' && ask.bid !== undefined && ask.bid !== now.bid?.amount) {
      if (!now.bid) throw new DraftError('OpenAI sets the bids of this ad group itself. Change that in ChatGPT Ads Manager.');
      const { billing_event_type, target_strategy, custom_audience_bid_multipliers: extra } = raw.bidding_config;
      body.bidding_config = now.bid.fixed
        ? { billing_event_type, max_bid_micros: Math.round(micros(ask.bid) / (now.bid.kind === 'thousand' ? 1000 : 1)), ...(extra?.length && { custom_audience_bid_multipliers: extra }) }
        : { billing_event_type, strategy: target_strategy, target_micros: micros(ask.bid) };
      said.push(`bid from ${f(now.bid.amount)} to ${f(ask.bid)}`);
    }
    const old = now.card, { title, body: words, link, fileId } = ask;
    if (level === 'ad' && (differs(title, old?.title) || differs(words, old?.body) || differs(link, old?.link) || (fileId && fileId !== old?.fileId))) {
      if (!old) throw new DraftError('This ad fills itself in from a product feed, so its text can only be changed in ChatGPT Ads Manager.');
      const card = { title: title ?? old.title, body: words ?? old.body, link: link ?? old.link! };
      if (card.title.length < 3 || card.title.length > old.limits.title) throw new DraftError(`Use a title of 3 to ${old.limits.title} letters.`);
      if (!card.body || card.body.length > old.limits.body) throw new DraftError(`Write a text of up to ${old.limits.body} letters.`);
      if (fileId && !old.canPicture) throw new DraftError('This ad has several pictures. Change them in ChatGPT Ads Manager.');
      const c = raw.creative, image = fileId || (old.canPicture ? old.fileId : '');
      body.creative = {
        type: 'chat_card', title: card.title, body: card.body, ...(card.link && { target_url: card.link }), ...(image && { file_id: image }), ...(c.price && { price: c.price }),
        // A crop belongs to the picture it was made for.
        ...(!fileId && c.image_crop && old.canPicture && { image_crop: c.image_crop }),
      };
      said.push([card.title !== old.title && 'title', card.body !== old.body && 'text', card.link !== old.link && 'website address', fileId && 'picture'].filter(Boolean).join(', '));
    }
    return { said, review: !!body.creative, send: async () => { await openaiPublisher.update(at.token, level, at.id, body); } };
  },
};
