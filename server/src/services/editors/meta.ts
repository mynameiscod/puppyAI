import { DRAFT_LIMITS, insideOf, insideText, placementProblem, PUBLISH_CTAS } from '@puppy/shared';
import { metaEditing } from '../../providers/meta-edit';
import { geoOf, WHOLE_UNITS } from '../../providers/meta-publish';
import { putWhere, putWho, readWhere, readWho } from '../audience';
import { addDays, dayStart, todayIn } from '../dates';
import { formatMoney } from '../performance';
import { countryName, placeOf, PLACES_MOST } from '../places';
import { DraftError } from '../platforms';
import { differs, NOTHING, type Editor, type Now } from './types';

type City = NonNullable<NonNullable<Now['audience']>['cities']>[number];
const MANAGER = 'Meta Ads Manager';
const kmOf = (c: any): number | null => (Number(c.radius) > 0 ? Math.round(Number(c.radius) * (c.distance_unit === 'mile' ? 1.609344 : 1)) : null);
const cityOf = (c: any): City => placeOf({ key: String(c.key), name: [c.name, c.region].filter(Boolean).join(', ') || String(c.key), radius: kmOf(c), country: c.country, region: c.region_id && String(c.region_id) });
const regionOf = (r: any): City => placeOf({ key: String(r.key), name: [r.name ?? String(r.key), r.country && countryName(r.country)].filter(Boolean).join(', '), kind: 'region', country: r.country });
const countryOf = (code: string): City => placeOf({ key: code, name: countryName(code), kind: 'country', country: code });
const zipOf = (z: any): City => placeOf({ key: String(z.key), name: [z.name ?? String(z.key).split(':').pop(), z.primary_city].filter(Boolean).join(', '), kind: 'zip', country: String(z.key).slice(0, 2), region: z.region_id && String(z.region_id), city: z.primary_city_id && String(z.primary_city_id) });
const LISTS = ['cities', 'regions', 'countries', 'zips'];
const website = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\//.test(v) && !/^https?:\/\/(fb\.me|m\.me|wa\.me|api\.whatsapp\.com)(\/|$)/.test(v);
const NO_LINK = /^(WHATSAPP_MESSAGE|MESSAGE_PAGE|INSTAGRAM_MESSAGE|CALL_NOW|CALL)$/;

function audienceOf(t: any): { audience: Now['audience']; note: string | null } {
  const notes: string[] = [], geo = t?.geo_locations ?? {};
  // Pins on the map and the like cannot be shown. Changing part of such a mix would hide what else is in it.
  const mixed = Object.entries(geo).some(([k, v]) => ![...LISTS, 'location_types'].includes(k) && Array.isArray(v) && v.length);
  const all = [...(geo.cities ?? []).map(cityOf), ...(geo.regions ?? []).map(regionOf), ...(geo.countries ?? []).map(countryOf), ...(geo.zips ?? []).map(zipOf)];
  // A longer list than Puppy can save back is left alone.
  const cities = !mixed && all.length && all.length <= PLACES_MOST ? all : null;
  if (!cities) notes.push(`Its places are of a kind or number that Puppy does not show, so they can be changed in ${MANAGER}.`);
  const auto = t?.targeting_automation?.advantage_audience === 1;
  if (auto) notes.push(`Advantage+ audience is on, so Meta decides about ages and gender. That can be changed in ${MANAGER}.`);
  const who = readWho(t);
  if (!who) notes.push(`Its interests and other details are combined in a way Puppy does not show, so they can be changed in ${MANAGER}.`);
  if (Object.keys(t?.exclusions ?? {}).length) notes.push('It also leaves out some people. That stays as it is.');
  const g = Array.isArray(t?.genders) ? t.genders.map(Number) : [];
  const audience = { cities, ages: auto ? null : { min: Number(t?.age_min) || 18, max: Number(t?.age_max) || 65 }, genders: auto ? null : g.length !== 1 ? 'all' as const : g[0] === 1 ? 'men' as const : 'women' as const, where: readWhere(t), who };
  return { audience, note: notes.join(' ') || null };
}

function cardOf(c: any): { card: Now['card']; note: string | null } {
  const story = c?.object_story_spec, link = story?.link_data, video = story?.video_data, data = link ?? video;
  const no = (note: string) => ({ card: null, note: `${note} Its text and picture can be changed in ${MANAGER}.` });
  if (Object.keys(c?.asset_feed_spec ?? {}).length) return no('This ad lets Meta mix several texts or pictures.');
  if (link?.child_attachments?.length) return no('This ad is a carousel.');
  if (c?.product_set_id || story?.template_data) return no('This ad fills itself in from a catalogue.');
  if (!data) return no('This ad shows a post that already exists.');
  const act = data.call_to_action, type = String(act?.type ?? ''), form = !!act?.value?.lead_gen_form_id;
  const page = link?.link ?? act?.value?.link;
  const site = !form && !NO_LINK.test(type) && website(page) ? page : null;
  const words = { title: String((link ? data.name : data.title) ?? ''), body: String(data.message ?? '') };
  const card: NonNullable<Now['card']> = {
    ...words, link: site, description: String((link ? data.description : data.link_description) ?? ''),
    cta: (form || site) && type ? type : null, ctas: form ? PUBLISH_CTAS.leads : site ? PUBLISH_CTAS.traffic : [],
    fileId: String(link?.image_hash ?? ''), canPicture: !!link,
    // An ad made elsewhere may already be longer than Puppy's own limit.
    limits: { title: Math.max(DRAFT_LIMITS.headline, words.title.length), body: Math.max(DRAFT_LIMITS.primaryText, words.body.length) },
  };
  return { card, note: video ? `The video itself can be changed in ${MANAGER}.` : null };
}

/** The same ad with new words. Everything Puppy does not show is kept. */
function storyWith(old: any, card: NonNullable<Now['card']>, fileId: string | undefined): object {
  const story = structuredClone(old), link = story.link_data, data = link ?? story.video_data;
  if (story.instagram_user_id) delete story.instagram_actor_id;
  data.message = card.body;
  if (link) { link.name = card.title; link.description = card.description; } else { data.title = card.title; data.link_description = card.description; }
  if (data.call_to_action && card.cta) data.call_to_action.type = card.cta;
  if (card.link) {
    if (link) link.link = card.link;
    if (data.call_to_action?.value?.link) data.call_to_action.value.link = card.link;
  }
  if (link && fileId) { link.image_hash = fileId; delete link.picture; delete link.image_crops; }
  // Meta answers with both the picture and its address, but takes only one.
  if (link?.image_hash) delete link.picture;
  if (!link && data.image_hash) delete data.image_url;
  return story;
}

export const metaEditor: Editor = {
  word: { campaign: 'campaign', adset: 'ad set', ad: 'ad' },

  async read({ token, id, account }, level) {
    const r = await metaEditing.read(token, level, id);
    if (String(r.account_id ?? '') !== account.externalId) throw new DraftError('This is not in that ad account.');
    const unit = WHOLE_UNITS.has(account.currency) ? 1 : 100, units = (v: unknown) => (Number(v) > 0 ? Number(v) / unit : null);
    const now: Now = { ...NOTHING, state: r.status === 'ACTIVE' ? 'on' : r.status === 'PAUSED' ? 'paused' : 'closed', name: String(r.name ?? '') };
    if (level !== 'ad') {
      Object.assign(now, { dailyBudget: units(r.daily_budget), totalBudget: units(r.lifetime_budget) });
      if (now.dailyBudget === null && now.totalBudget === null) now.note = level === 'campaign' ? 'The budget is on its ad sets. Edit an ad set to change it.' : 'The budget is on its campaign. Edit the campaign to change it.';
    }
    if (level === 'adset') {
      const end = Date.parse(r.end_time ?? ''), { audience, note } = audienceOf(r.targeting);
      Object.assign(now, { ends: true, endDate: end > 0 ? todayIn(account.timezone, new Date(end - 1000)) : null, audience, note: [now.note, note].filter(Boolean).join(' ') || null });
    }
    if (level === 'ad') Object.assign(now, cardOf(r.creative));
    return { raw: r, now };
  },

  plan(level, ask, { at, raw, now }) {
    const fields: Record<string, string | number | object> = {}, said: string[] = [], { currency, timezone, externalId } = at.account;
    const f = (n: number | null) => (n === null ? 'none' : formatMoney(n, currency));
    if (ask.name) { fields.name = ask.name; said.push(`name to "${ask.name}"`); }
    for (const [field, theirs, label] of [['dailyBudget', 'daily_budget', 'daily budget'], ['totalBudget', 'lifetime_budget', 'total budget']] as const) {
      const amount = ask[field];
      if (amount === undefined || amount === now[field]) continue;
      if (now[field] === null) throw new DraftError(`There is no ${label} here. Change the kind of budget in ${MANAGER}.`);
      fields[theirs] = Math.round(amount * (WHOLE_UNITS.has(currency) ? 1 : 100));
      said.push(`${label} from ${f(now[field])} to ${f(amount)}`);
    }
    if (now.ends && differs(ask.endDate, now.endDate)) {
      if (!ask.endDate && now.totalBudget !== null) throw new DraftError('An ad set with a total budget needs a last day.');
      // Meta writes "no end" as 0.
      fields.end_time = ask.endDate ? Math.floor(dayStart(addDays(ask.endDate, 1), timezone).getTime() / 1000) : 0;
      said.push(`last day to ${ask.endDate ?? 'none'}`);
    }
    const a = now.audience;
    if (a) {
      // Meta replaces the whole audience, so everything else in it is sent back as it was.
      const t = structuredClone(raw.targeting ?? {}), before = said.length;
      if (a.cities && differs(ask.cities, a.cities)) {
        if (!ask.cities!.length) throw new DraftError('Choose at least one place.');
        const inside = insideOf(ask.cities!);
        if (inside) throw new DraftError(insideText(inside));
        const same = new Map<string, any>((raw.targeting.geo_locations.cities ?? []).map((c: any) => [String(c.key), c]));
        for (const k of LISTS) delete t.geo_locations[k];
        Object.assign(t.geo_locations, geoOf(ask.cities!.map((c) => ({ key: c.key, radiusKm: c.radius, kind: c.kind }))));
        // A city that did not change goes back exactly as Meta gave it.
        if (t.geo_locations.cities) t.geo_locations.cities = ask.cities!.filter((c) => !c.kind).map((c, i) => { const had = same.get(c.key); return had && kmOf(had) === c.radius ? had : t.geo_locations.cities[i]; });
        said.push(`places to ${ask.cities!.map((c) => c.name).join('; ').slice(0, 200)}`);
      }
      if (a.ages && differs(ask.ages, a.ages)) {
        if (ask.ages!.min > ask.ages!.max) throw new DraftError('The youngest age must not be above the oldest age.');
        Object.assign(t, { age_min: ask.ages!.min, age_max: ask.ages!.max });
        said.push(`ages to ${ask.ages!.min} to ${ask.ages!.max}`);
      }
      if (a.genders && differs(ask.genders, a.genders)) {
        if (ask.genders === 'all') delete t.genders; else t.genders = [ask.genders === 'men' ? 1 : 2];
        said.push(`gender to ${ask.genders === 'all' ? 'everyone' : ask.genders}`);
      }
      if (differs(ask.where, a.where)) {
        const problem = placementProblem(ask.where!);
        if (problem) throw new DraftError(problem);
        putWhere(t, ask.where!);
        said.push(`placements to ${ask.where!.placements.length ? `${ask.where!.placements.length} chosen` : 'automatic'}${ask.where!.devices === 'all' ? '' : `, ${ask.where!.devices} only`}`);
      }
      if (a.who && differs(ask.who, a.who)) {
        putWho(t, ask.who!);
        said.push(`detailed audience to ${[...ask.who!.details.map((x) => x.name), ...(ask.who!.education.length ? [`${ask.who!.education.length} education ${ask.who!.education.length === 1 ? 'level' : 'levels'}`] : [])].join('; ').slice(0, 200) || 'everyone'}`);
      }
      if (said.length > before) fields.targeting = t;
    }
    const old = now.card, { title, body, link, description, cta, fileId } = ask;
    let story: object | null = null;
    if (level === 'ad' && (differs(title, old?.title) || differs(body, old?.body) || differs(link, old?.link) || differs(description, old?.description) || differs(cta, old?.cta) || (fileId && fileId !== old?.fileId))) {
      if (!old) throw new DraftError(`This ad's text can only be changed in ${MANAGER}.`);
      const card = { ...old, title: title ?? old.title, body: body ?? old.body, link: old.link && (link ?? old.link), description: description ?? old.description, cta: old.cta && (cta ?? old.cta) };
      if (!card.body) throw new DraftError('Write the main text.');
      if (!card.title) throw new DraftError('Write a headline.');
      if (card.title.length > old.limits.title) throw new DraftError(`Shorten the headline to ${old.limits.title} letters.`);
      if (card.body.length > old.limits.body) throw new DraftError(`Shorten the main text to ${old.limits.body} letters.`);
      if (card.cta && card.cta !== old.cta && !old.ctas.includes(card.cta)) throw new DraftError('Meta does not accept this button for this kind of ad. Choose another one.');
      if (fileId && !old.canPicture) throw new DraftError(`The video of this ad can only be changed in ${MANAGER}.`);
      story = storyWith(raw.creative.object_story_spec, card, fileId);
      said.push([card.title !== old.title && 'headline', card.body !== old.body && 'main text', card.description !== old.description && 'description', card.link !== old.link && 'website address', card.cta !== old.cta && 'button', fileId && fileId !== old.fileId && 'picture'].filter(Boolean).join(', '));
    }
    return {
      said, review: !!story,
      // Meta cannot change the words of an ad. It gets a new version, and the ad is pointed at that.
      send: async () => {
        if (story) fields.creative = { creative_id: await metaEditing.newVersion(at.token, externalId, raw.creative, ask.name ?? now.name, story) };
        await metaEditing.update(at.token, at.id, fields);
      },
    };
  },
};
