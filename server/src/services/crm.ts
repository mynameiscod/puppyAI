import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { guessReason, guessStep, type CrmDto, type CrmMapping, type CrmRow, type CrmTestDto, type FunnelStep, type ReasonGroup } from '@puppy/shared';
import { Account, AdMetric, Crm, CrmLead, Metric, type Id } from '../models';
import { open, seal } from './crypto';
import { addDays, todayIn } from './dates';

/** Thrown with a sentence the owner can act on. */
export class CrmError extends Error {}

export const CRM_DAYS = 90;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 50_000;
export const EMPTY_MAPPING: CrmMapping = { id: '', created: '', campaign: '', campaignId: '', adId: '', stage: '', fee: '', source: '', counselor: '', firstCall: '', lostReason: '', stageAt: '' };

/** Campaign names match whatever the spaces or capitals. */
export const campaignKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
export const tokenContext = (tenantId: Id) => `${String(tenantId)}:crm`;

// A client types the address, so it must never reach this server's own network or a cloud's metadata service.
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(ip, bits, 'ipv6');
export function isPrivate(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return isPrivate(mapped);
  const kind = net.isIP(ip);
  return kind === 0 || blocked.check(ip, kind === 4 ? 'ipv4' : 'ipv6');
}

const safeLookup: net.LookupFunction = (host, options, done) => {
  dns.lookup(host, { ...options, all: true }, (e, list) => {
    if (e) return done(e, '', 4);
    const addresses = list as dns.LookupAddress[];
    if (!addresses.length || addresses.some((a) => isPrivate(a.address))) return done(new CrmError('That address points to a private network. Use your CRM\'s public web address.'), '', 4);
    if ((options as { all?: boolean }).all) return (done as any)(null, addresses);
    done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** One GET: https only, public addresses only, no redirects, size and time limits. */
function fetchSafe(address: string, headers: Record<string, string>, maxBytes: number, tooBig: string, timeout = 60_000): Promise<{ body: Buffer; type: string }> {
  let url: URL;
  try { url = new URL(address); } catch { return Promise.reject(new CrmError('The address does not look right. It should start with https://')); }
  if (url.protocol !== 'https:') return Promise.reject(new CrmError('The address must start with https://, so your leads travel encrypted.'));
  if (url.username || url.password) return Promise.reject(new CrmError('Put the key in the key box, not in the address.'));
  if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivate(url.hostname.replace(/^\[|\]$/g, ''))) return Promise.reject(new CrmError('That address points to a private network. Use your CRM\'s public web address.'));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'PuppyAds/1.0', ...headers }, lookup: safeLookup, timeout }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); return reject(new CrmError('The CRM sent Puppy to another address. Use the final address instead.')); }
      if (status === 401 || status === 403) { res.resume(); return reject(new CrmError('The CRM did not accept the key. Check the key and the header name.')); }
      if (status === 404) { res.resume(); return reject(new CrmError('The CRM says this address does not exist. Check it.')); }
      if (status >= 400) { res.resume(); return reject(new CrmError(`The CRM answered with an error (${status}). Try again later, or check the address.`)); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(new CrmError(tooBig)); }
        else chunks.push(c);
      });
      res.on('end', () => resolve({ body: Buffer.concat(chunks), type: String(res.headers['content-type'] ?? '') }));
    });
    req.on('timeout', () => req.destroy(new CrmError('The CRM took too long to answer. Try again later.')));
    req.on('error', (e) => reject(e instanceof CrmError ? e : new CrmError('Puppy could not reach the CRM at that address. Check it, and that it is open to the internet.')));
  });
}

/** Calls to the client's CRM. Kept on an object so tests can replace them. */
export const crmHttp = {
  async get(address: string, headers: Record<string, string>): Promise<unknown> {
    const { body } = await fetchSafe(address, { Accept: 'application/json', ...headers }, MAX_BYTES, 'The CRM sent more than 20 MB. Ask for fewer days with {from} and {to} in the address.');
    try { return JSON.parse(body.toString('utf8')); } catch { throw new CrmError('The CRM did not answer with JSON. Check that the address returns leads as JSON.'); }
  },
  /** A call recording: at most 100 MB, which is hours of phone audio. */
  audio(address: string, headers: Record<string, string>): Promise<{ body: Buffer; type: string }> {
    return fetchSafe(address, headers, 100 * 1024 * 1024, 'The recording is bigger than 100 MB.', 5 * 60_000);
  },
};

/** The list of leads in an answer: at the path given, or the answer itself, or its first list. */
export function findRecords(body: unknown, path: string): Record<string, unknown>[] {
  let at: unknown = body;
  if (path.trim()) for (const part of path.trim().split('.')) at = (at as any)?.[part];
  else if (!Array.isArray(at) && at && typeof at === 'object') at = Object.values(at).find(Array.isArray);
  if (!Array.isArray(at)) throw new CrmError(path.trim() ? `No list of leads was found at "${path.trim()}". Check where the list sits in the answer.` : 'No list of leads was found in the answer. Say where it sits, like "data" or "data.leads".');
  return at.filter((r) => r && typeof r === 'object') as Record<string, unknown>[];
}

/** Nested fields are read as "a.b", up to three levels. */
export function flatten(record: Record<string, unknown>, prefix = '', depth = 0, out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(record)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) flatten(v as Record<string, unknown>, name, depth + 1, out);
    else if (v != null && typeof v !== 'object') out[name] = String(v);
  }
  return out;
}

/** "2026-12-01", "2026-12-01T10:00:00Z", a timestamp, or "01/12/2026" (day first, as in India). */
export function toDay(value: string): string | null {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(v);
  if (dmy) return `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
  const n = Number(v);
  const d = Number.isFinite(n) && v !== '' ? new Date(n < 1e12 ? n * 1000 : n) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

const clip = (s: string | undefined, n: number) => (s ?? '').trim().slice(0, n);
export function toRows(records: Record<string, unknown>[], mapping: CrmMapping): CrmRow[] {
  return records.slice(0, MAX_ROWS).map((r) => {
    const f = flatten(r);
    return {
      id: clip(f[mapping.id], 100), created: clip(f[mapping.created], 40), campaign: clip(f[mapping.campaign], 200),
      campaignId: clip(f[mapping.campaignId], 40), adId: clip(f[mapping.adId], 40), stage: clip(f[mapping.stage], 80),
      fee: mapping.fee ? clip(f[mapping.fee], 40) : '',
      source: mapping.source ? clip(f[mapping.source], 80) : '',
      counselor: mapping.counselor ? clip(f[mapping.counselor], 60) : '',
      firstCall: mapping.firstCall ? clip(f[mapping.firstCall], 40) : '',
      lostReason: mapping.lostReason ? clip(f[mapping.lostReason], 80) : '',
      stageAt: mapping.stageAt ? clip(f[mapping.stageAt], 40) : '',
    };
  });
}

/**
 * A date with a time, as CRMs write it: ISO, "2026-12-23 08:13:38", "23/12/2026 8:13 pm" or a timestamp.
 * Without a zone it is read as UTC: both times of a lead come from the same CRM, so the gap between them is right.
 * A date alone has no time to measure speed with, so it gives null.
 */
export function toTime(value: string): Date | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(v);
  if (iso) {
    const [, y, mo, d, h, mi, se, frac, zone] = iso;
    const ms = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +(se ?? 0), Math.round(Number(frac ?? 0) * 1000));
    if (!zone || /^z$/i.test(zone)) return new Date(ms);
    const z = /([+-])(\d{2}):?(\d{2})/.exec(zone)!;
    return new Date(ms - (z[1] === '-' ? -1 : 1) * (+z[2]! * 60 + +z[3]!) * 60_000);
  }
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(v);
  if (dmy) {
    let h = +dmy[4]!;
    if (dmy[7]) h = (h % 12) + (/pm/i.test(dmy[7]) ? 12 : 0);
    return new Date(Date.UTC(+dmy[3]!, +dmy[2]! - 1, +dmy[1]!, h, +dmy[5]!, +(dmy[6] ?? 0)));
  }
  if (/^\d{10}(\d{3})?$/.test(v)) { const n = Number(v); return new Date(n < 1e12 ? n * 1000 : n); }
  return null;
}

/** An amount as CRMs write it: "₹35,000", "35000.00", "Rs. 35,000/-". Null when there is none. */
export function toAmount(value: string): number | null {
  const m = /\d[\d,]*(?:\.\d+)?/.exec(value);
  // A minus sign right before the number means a refund or a mistake, not a payment.
  if (!m || value.slice(0, m.index).trim().endsWith('-')) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) && n < 1e10 ? Math.round(n * 100) / 100 : null;
}

/** Keeps the leads and learns new stage names. Returns how many were kept and skipped. */
export async function saveRows(tenantId: Id, rows: CrmRow[], now = new Date()): Promise<{ saved: number; skipped: number }> {
  const good = rows.flatMap((r) => {
    const created = r.id ? toDay(r.created) : null;
    return created ? [{ ...r, created, createdTime: toTime(r.created) }] : [];
  });
  // A pipeline update, so each lead's stage time and the stages seen can be worked out from what was saved before.
  // Every value from the CRM goes in as a literal: a value starting with "$" must never be read as a field.
  const lit = (v: unknown) => ({ $literal: v });
  for (let i = 0; i < good.length; i += 1000) {
    await CrmLead.collection.bulkWrite(good.slice(i, i + 1000).map((r) => {
      const stage = r.stage, crmTime = toTime(r.stageAt ?? '');
      const moved = { $or: [{ $ne: ['$stage', lit(stage)] }, { $eq: [{ $ifNull: ['$stageAt', null] }, null] }] };
      return {
        updateOne: {
          filter: { tenantId, externalId: r.id },
          update: [{ $set: {
            created: lit(r.created), campaign: lit(r.campaign), campaignKey: lit(campaignKey(r.campaign)), campaignId: lit(r.campaignId), linkedFrom: lit(null), adId: lit(r.adId), stage: lit(stage), fee: lit(toAmount(r.fee ?? '')),
            createdAt: lit(r.createdTime), firstCallAt: lit(toTime(r.firstCall ?? '')), source: lit((r.source ?? '').trim().slice(0, 80)), counselor: lit((r.counselor ?? '').trim().slice(0, 60)), lostReason: lit((r.lostReason ?? '').trim().slice(0, 80)),
            stageAt: crmTime ? lit(crmTime) : { $cond: [moved, lit(now), '$stageAt'] },
            stagesSeen: stage ? { $slice: [{ $setUnion: [{ $ifNull: ['$stagesSeen', []] }, lit([stage])] }, 30] } : { $ifNull: ['$stagesSeen', []] },
            syncedAt: lit(now),
          } }],
          upsert: true,
        },
      };
    }), { ordered: false });
  }
  await learnStages(tenantId);
  await linkAdCampaigns(tenantId);
  await linkNames(tenantId);
  return { saved: good.length, skipped: rows.length - good.length };
}

/**
 * Many CRMs keep only the ad ID, or a source like "meta_form" in place of the campaign. A lead with an ad ID and no
 * campaign ID gets the campaign that ad belongs to, from the ads Puppy reads. Runs after each CRM read and each ad sync,
 * because an ad's numbers can arrive after its leads.
 */
export async function linkAdCampaigns(tenantId: Id): Promise<number> {
  // An ad ID is exact, so it also replaces a campaign that came only from a linked name.
  const waiting = { tenantId, $or: [{ campaignId: '' }, { linkedFrom: '' }] };
  const adIds = (await CrmLead.distinct('adId', { ...waiting, adId: { $nin: ['', null] } })) as string[];
  if (!adIds.length) return 0;
  const pairs = await AdMetric.aggregate<{ _id: string; c: string }>([
    { $match: { tenantId, adId: { $in: adIds } } },
    { $group: { _id: '$adId', c: { $first: '$campaignId' } } },
  ]);
  if (!pairs.length) return 0;
  const done = await CrmLead.bulkWrite(pairs.map((p) => ({ updateMany: { filter: { ...waiting, adId: p._id }, update: { $set: { campaignId: p.c, linkedFrom: null } } } })), { ordered: false });
  return done.modifiedCount;
}

type NameLink = { key: string; campaignId: string };
/** The campaigns Puppy knows, under their latest name. */
async function knownCampaigns(tenantId: Id): Promise<CrmDto['campaigns']> {
  const [rows, accounts] = await Promise.all([
    Metric.aggregate<{ _id: string; name: string; a: Id }>([{ $match: { tenantId } }, { $sort: { date: 1 } }, { $group: { _id: '$campaignId', name: { $last: '$campaignName' }, a: { $last: '$accountId' } } }]),
    Account.find({ tenantId }).select('network'),
  ]);
  const network = new Map(accounts.map((a) => [String(a._id), a.network]));
  return rows.flatMap((r) => { const n = network.get(String(r.a)); return r._id && n ? [{ id: r._id, name: r.name || 'Unnamed campaign', network: n }] : []; })
    .sort((a, b) => a.name.localeCompare(b.name));
}
const nameKeys = async (tenantId: Id) => ((await Metric.distinct('campaignName', { tenantId })) as string[]).map(campaignKey).filter(Boolean);

/**
 * Many websites save their own short name, like "chatgpt_ads", in place of the campaign's. Leads with a name the owner
 * linked get that campaign's ID, which every page looks at first. A lead that already has a real campaign keeps it.
 */
export async function linkNames(tenantId: Id): Promise<void> {
  const links = ((await Crm.findOne({ tenantId }).select('nameLinks'))?.nameLinks ?? []) as NameLink[];
  // Straight to the driver: both updates copy one field into another.
  const leads = CrmLead.collection;
  await leads.updateMany({ tenantId, linkedFrom: { $type: 'string' }, ...(links.length && { $nor: links.map((l) => ({ campaignKey: l.key, campaignId: l.campaignId })) }) },
    [{ $set: { campaignId: '$linkedFrom', linkedFrom: null } }]);
  if (!links.length) return;
  const [ids, names] = await Promise.all([Metric.distinct('campaignId', { tenantId }) as Promise<string[]>, nameKeys(tenantId)]);
  for (const l of links) {
    if (names.includes(l.key)) continue;
    await leads.updateMany({ tenantId, campaignKey: l.key, linkedFrom: null, campaignId: { $nin: ids.filter(Boolean) } },
      [{ $set: { linkedFrom: { $ifNull: ['$campaignId', ''] }, campaignId: { $literal: l.campaignId } } }]);
  }
}

/** Changes only the names sent. An empty campaign takes a link away. */
export async function saveNameLinks(tenantId: Id, sent: { name: string; campaignId: string }[]): Promise<void> {
  const crm = await Crm.findOne({ tenantId });
  if (!crm) throw new CrmError('Set up a CRM first.');
  const ids = new Set(await Metric.distinct('campaignId', { tenantId }) as string[]);
  const links = new Map(((crm.nameLinks ?? []) as NameLink[]).map((l) => [l.key, l.campaignId]));
  for (const { name, campaignId } of sent) {
    const key = campaignKey(name);
    if (!key) continue;
    if (!campaignId) links.delete(key);
    else if (ids.has(campaignId)) links.set(key, campaignId);
    else throw new CrmError('One of those campaigns is no longer in Puppy. Reload the page and try again.');
  }
  if (links.size > 500) throw new CrmError('That is more linked names than Puppy can keep.');
  await Crm.updateOne({ _id: crm._id }, { nameLinks: [...links].map(([key, campaignId]) => ({ key, campaignId })) });
  await linkNames(tenantId);
}

type StageMap = { name: string; step: FunnelStep }[];
async function learnStages(tenantId: Id) {
  const crm = await Crm.findOne({ tenantId });
  if (!crm) return;
  const known = (crm.stageMap ?? []) as StageMap;
  const names = (await CrmLead.distinct('stage', { tenantId })) as string[];
  const fresh = names.filter((n) => n && !known.some((k) => k.name === n)).map((name) => ({ name, step: guessStep(name) }));
  if (fresh.length) await Crm.updateOne({ _id: crm._id }, { stageMap: [...known, ...fresh] });
}

export function fillAddress(url: string, now: Date, timezone = 'Asia/Kolkata', days = CRM_DAYS) {
  const to = todayIn(timezone, now);
  return url.replace(/\{from\}/g, encodeURIComponent(addDays(to, -days))).replace(/\{to\}/g, encodeURIComponent(to));
}
export const headersFor = (authHeader: string, token: string): Record<string, string> =>
  authHeader && token ? { [authHeader]: /^authorization$/i.test(authHeader) && !/\s/.test(token) ? `Bearer ${token}` : token } : {};

/** Tries an address before it is saved, and lists the fields of its leads with a short example each. */
export async function testCrm(url: string, authHeader: string, token: string, recordsPath: string, now = new Date()): Promise<CrmTestDto> {
  const records = findRecords(await crmHttp.get(fillAddress(url, now), headersFor(authHeader, token)), recordsPath);
  const fields = new Map<string, string>();
  for (const r of records.slice(0, 20)) for (const [k, v] of Object.entries(flatten(r))) if (!fields.has(k) || (!fields.get(k) && v)) fields.set(k, v.slice(0, 40));
  return { count: records.length, fields: [...fields].slice(0, 80).map(([name, example]) => ({ name, example })) };
}

export async function syncCrm(tenantId: Id, now = new Date()): Promise<void> {
  const crm = await Crm.findOne({ tenantId }).select('+sealedToken');
  if (!crm || crm.provider !== 'custom_api' || !crm.url) return;
  await Crm.updateOne({ _id: crm._id }, { syncing: true });
  try {
    const token = crm.sealedToken ? open(crm.sealedToken, tokenContext(tenantId)) : '';
    const body = await crmHttp.get(fillAddress(crm.url, now), headersFor(crm.authHeader, token));
    await saveRows(tenantId, toRows(findRecords(body, crm.recordsPath), { ...EMPTY_MAPPING, ...(crm.mapping as CrmMapping) }), now);
    await Crm.updateOne({ _id: crm._id }, { syncing: false, lastSyncAt: now, lastError: null });
  } catch (e) {
    const message = e instanceof CrmError ? e.message : 'Puppy could not read the CRM. Try again later.';
    if (!(e instanceof CrmError)) console.error(`[crm] ${tenantId}: ${(e as Error)?.message}`);
    await Crm.updateOne({ _id: crm._id }, { syncing: false, lastError: message });
  }
}

export const sealToken = (tenantId: Id, token: string) => seal(token, tokenContext(tenantId));

export async function toCrmDto(tenantId: Id): Promise<CrmDto> {
  const crm = await Crm.findOne({ tenantId }).select('+sealedToken');
  const [counts, campaigns, lostPairs, groupOf] = await Promise.all([
    CrmLead.aggregate<{ _id: string; n: number }>([{ $match: { tenantId } }, { $group: { _id: '$stage', n: { $sum: 1 } } }]),
    Metric.distinct('campaignName', { tenantId }),
    CrmLead.aggregate<{ _id: { r: string; s: string }; n: number }>([{ $match: { tenantId } }, { $group: { _id: { r: '$lostReason', s: '$stage' }, n: { $sum: 1 } } }]),
    reasonGroups(tenantId),
  ]);
  const keys = new Set((campaigns as string[]).map(campaignKey));
  const ids = new Set((await Metric.distinct('campaignId', { tenantId })) as string[]);
  const matched = await CrmLead.countDocuments({ tenantId, $or: [{ campaignKey: { $in: [...keys] } }, { campaignId: { $in: [...ids].filter(Boolean) } }] });
  const [known, named] = await Promise.all([
    knownCampaigns(tenantId),
    CrmLead.aggregate<{ _id: string; name: string; n: number }>([
      { $match: { tenantId, campaignKey: { $nin: ['', null, ...keys] }, $or: [{ linkedFrom: { $type: 'string' } }, { campaignId: { $nin: [...ids].filter(Boolean) } }] } },
      { $group: { _id: '$campaignKey', name: { $last: '$campaign' }, n: { $sum: 1 } } }, { $sort: { n: -1, _id: 1 } }, { $limit: 200 },
    ]),
  ]);
  const links = new Map(((crm?.nameLinks ?? []) as NameLink[]).filter((l) => known.some((c) => c.id === l.campaignId)).map((l) => [l.key, l.campaignId]));
  const map = (crm?.stageMap ?? []) as StageMap;
  const stepOf = (stage: string) => map.find((m) => m.name === stage)?.step ?? guessStep(stage);
  const reasons = new Map<string, number>();
  for (const p of lostPairs) {
    const r = reasonOf(p._id.r, p._id.s, stepOf(p._id.s ?? ''));
    if (r) reasons.set(r, (reasons.get(r) ?? 0) + p.n);
  }
  return {
    provider: (crm?.provider as CrmDto['provider']) ?? null,
    url: crm?.url ?? '', authHeader: crm?.authHeader ?? '', tokenSaved: !!crm?.sealedToken, recordsPath: crm?.recordsPath ?? '',
    mapping: { ...EMPTY_MAPPING, ...((crm?.mapping ?? {}) as CrmMapping) },
    stages: counts.filter((c) => c._id).sort((a, b) => b.n - a.n).map((c) => ({ name: c._id, leads: c.n, step: map.find((m) => m.name === c._id)?.step ?? guessStep(c._id) })),
    reasons: [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([name, leads]) => ({ name, leads, group: groupOf(name) })),
    names: named.map((x) => ({ name: x.name, leads: x.n, campaignId: links.get(x._id) ?? '' })), campaigns: known,
    leads: counts.reduce((s, c) => s + c.n, 0), matched,
    lastSyncAt: crm?.lastSyncAt?.toISOString() ?? null, lastError: crm?.lastError ?? null, syncing: !!crm?.syncing,
  };
}

/** A lost lead's reason: the reason field, or the stage itself when it says more than "lost", like "Not eligible". Empty when unknown. */
const GENERIC_LOST = /^\s*(lead\s+)?(lost|dead|closed[\s-]*lost|dropped)\s*$/i;
export function reasonOf(lostReason: string | null | undefined, stage: string | null | undefined, step: FunnelStep): string {
  if (step !== 'lost') return '';
  const r = (lostReason ?? '').trim();
  if (r) return r;
  const s = (stage ?? '').trim();
  return s && !GENERIC_LOST.test(s) ? s : '';
}

/** Lost reason -> group: the owner's choice, else Puppy's guess. */
export async function reasonGroups(tenantId: Id): Promise<(reason: string) => ReasonGroup> {
  const crm = await Crm.findOne({ tenantId });
  const chosen = new Map(((Array.isArray(crm?.reasonMap) ? crm.reasonMap : []) as { name: string; group: ReasonGroup }[]).map((m) => [m.name, m.group]));
  return (reason) => chosen.get(reason) ?? guessReason(reason);
}

/** Stage name -> step, for the brief. */
export async function stageSteps(tenantId: Id): Promise<Map<string, FunnelStep>> {
  const crm = await Crm.findOne({ tenantId });
  return new Map(((crm?.stageMap ?? []) as StageMap).map((m) => [m.name, m.step]));
}
