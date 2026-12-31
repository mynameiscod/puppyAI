import type { MapAreaDto } from '@puppy/shared';
import { env } from '../env';
import { MapArea } from '../models';
import { ProviderError } from './types';

/**
 * Where a city or state lies, from OpenStreetMap's free search. Its rules: at most one request a second for the whole of Puppy,
 * answers kept here, no searching while someone types, and a name that says who is asking. Only the name of the place is sent.
 */
const HOST = 'https://nominatim.openstreetmap.org';
const DAY = 86_400_000, GAP = 1100, MOST_WAITING = 60;
/** A district or county often has its city's name but is much larger, so those are not taken for the city. */
const CITY = new Set(['city', 'town', 'village', 'municipality', 'local_authority', 'suburb', 'city_district']);
const STATE = new Set(['state', 'province', 'region', 'territory', 'union_territory']);
const KINDS = { city: CITY, region: STATE, zip: new Set(['postcode']) };
export interface Place { kind: 'city' | 'region' | 'zip'; name: string; country: string | null }

let last: Promise<unknown> = Promise.resolve(), waiting = 0;
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (waiting >= MOST_WAITING) return Promise.reject(new ProviderError('temporary', 'The map is busy. Try again in a minute.'));
  waiting++;
  const mine = last.then(run).finally(() => { waiting--; });
  last = mine.catch(() => undefined).then(() => new Promise((r) => { setTimeout(r, GAP).unref(); }));
  return mine;
}

async function ask({ kind, name, country }: Place): Promise<MapAreaDto | null> {
  const q = new URLSearchParams({ ...(kind === 'zip' ? { postalcode: name } : { q: name }), format: 'jsonv2', limit: '8', polygon_geojson: '1', polygon_threshold: kind === 'region' ? '0.01' : '0.002', 'accept-language': 'en', ...(country && { countrycodes: country.toLowerCase() }) });
  let rows: any;
  try {
    const r = await fetch(`${HOST}/search?${q}`, { headers: { 'User-Agent': `PuppyAds/1.0 (+${env.appUrl})` }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(String(r.status));
    rows = await r.json();
    if (!Array.isArray(rows)) throw new Error('not a list');
  } catch (e) {
    console.warn(`[map] ${(e as Error).message}`);
    throw new ProviderError('temporary', 'The map is not available right now.');
  }
  const right = rows.filter((x: any) => KINDS[kind].has(x.addresstype) && ['boundary', 'place'].includes(x.category) && Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lon)));
  const shaped = right.find((x: any) => /Polygon$/.test(x.geojson?.type ?? '')), at = right[0];
  if (!at) return null;
  const polygons: number[][][][] = shaped ? (shaped.geojson.type === 'Polygon' ? [shaped.geojson.coordinates] : shaped.geojson.coordinates) : [];
  const near = (n: number) => Number(n.toFixed(kind === 'region' ? 3 : 4));
  // The outer lines only. A coast can have hundreds of tiny islands.
  const rings = polygons.map((p) => (p[0] ?? []).map(([lon, lat]) => [near(lat!), near(lon!)] as [number, number])).filter((r) => r.length > 3).sort((a, b) => b.length - a.length).slice(0, 40);
  return { lat: Number((shaped ?? at).lat), lon: Number((shaped ?? at).lon), rings };
}

export async function areaOf(place: Place): Promise<MapAreaDto | null> {
  const _id = `${place.kind}:${place.country ?? ''}:${place.name.toLowerCase()}`;
  const read = async () => MapArea.findById(_id).lean();
  const have = (await read()) ?? await inTurn(async () => {
    const already = await read();
    if (already) return already;
    const area = await ask(place);
    const expiresAt = new Date(Date.now() + (area ? 180 : 7) * DAY);
    await MapArea.updateOne({ _id }, { area, expiresAt }, { upsert: true });
    return { area };
  });
  return (have.area as MapAreaDto | null) ?? null;
}
