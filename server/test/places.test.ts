import { clearDb, startDb, stopDb } from './setup';
import { insideOf, pincodesIn } from '@puppy/shared';
import { MapArea } from '../src/models';
import { geoOf, metaPublisher } from '../src/providers/meta-publish';
import { areaOf } from '../src/providers/osm';
import { isPlaceList, placeOf } from '../src/services/places';

beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => { jest.restoreAllMocks(); await clearDb(); });

const VJA = { key: '9', name: 'Vijayawada, Andhra Pradesh', radius: 25, country: 'IN', region: '1' };
const AP = { key: '1', name: 'Andhra Pradesh, India', radius: null, kind: 'region' as const, country: 'IN' };
const IN = { key: 'IN', name: 'India', radius: null, kind: 'country' as const, country: 'IN' };
const PIN = { key: 'IN:520001', name: '520001, Vijayawada', radius: null, kind: 'zip' as const, country: 'IN', region: '1', city: '9' };
const answer = (rows: unknown, status = 200) => jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(rows), { status }));
const box = [[80, 16], [81, 16], [81, 17], [80, 16]];

test('Meta gets cities, states and countries each in their own list', () => {
  expect(geoOf([{ key: '9', radiusKm: 25 }, { key: '1', radiusKm: null, kind: 'region' }, { key: 'US', radiusKm: null, kind: 'country' }])).toEqual({ cities: [{ key: '9', radius: 25, distance_unit: 'kilometer' }], regions: [{ key: '1' }], countries: ['US'] });
  expect(geoOf([{ key: 'IN', radiusKm: null, kind: 'country' }])).toEqual({ countries: ['IN'] });
});

test('a search finds all four kinds', async () => {
  const f = answer({ data: [{ key: 'IN', name: 'India', type: 'country' }, { key: '1', name: 'Andhra Pradesh', type: 'region', country_code: 'IN', country_name: 'India' }, { key: '9', name: 'Vijayawada', type: 'city', region: 'Andhra Pradesh', region_id: 1, country_code: 'IN', country_name: 'India' }, { key: 'IN:520001', name: '520001', type: 'zip', region: 'Andhra Pradesh', region_id: 1, primary_city: 'Vijayawada', primary_city_id: 9, country_code: 'IN', country_name: 'India' }, { key: 'x', name: 'Z', type: 'neighborhood' }] });
  expect(await metaPublisher.searchCities('T', 'a')).toEqual([
    { key: 'IN', name: 'India', region: '', country: '', kind: 'country', countryCode: 'IN', regionKey: '', city: '', cityKey: '' },
    { key: '1', name: 'Andhra Pradesh', region: '', country: 'India', kind: 'region', countryCode: 'IN', regionKey: '', city: '', cityKey: '' },
    { key: '9', name: 'Vijayawada', region: 'Andhra Pradesh', country: 'India', kind: 'city', countryCode: 'IN', regionKey: '1', city: '', cityKey: '' },
    { key: 'IN:520001', name: '520001', region: 'Andhra Pradesh', country: 'India', kind: 'zip', countryCode: 'IN', regionKey: '1', city: 'Vijayawada', cityKey: '9' }]);
  expect(new URL(String(f.mock.calls[0]![0])).searchParams.get('location_types')).toBe('["city","region","country","zip"]');
});

test('a place inside another one is noticed, and only sound places are taken', () => {
  expect(insideOf([VJA, AP])).toEqual([VJA, AP]);
  expect(insideOf([AP, IN])).toEqual([AP, IN]);
  expect(insideOf([VJA, { ...AP, key: '2' }, { ...IN, key: 'US' }])).toBeNull();
  expect(insideOf([PIN, VJA])).toEqual([PIN, VJA]);
  expect(insideOf([PIN, AP])).toEqual([PIN, AP]);
  expect(insideOf([PIN, { ...PIN, key: 'IN:520002' }, { ...VJA, key: '8' }])).toBeNull();
  expect(isPlaceList([VJA, AP, IN, PIN], 50, 17)).toBe(true);
  for (const bad of [{ ...AP, radius: 25 }, { ...IN, key: '5' }, { ...AP, key: 'IN' }, { ...VJA, kind: 'zip' }, { ...PIN, radius: 20 }, { ...PIN, key: '520001' }, { ...PIN, city: 9 }, { ...VJA, radius: 5 }, { ...VJA, country: { $ne: 1 } }, null]) expect(isPlaceList([bad], 50, 17)).toBe(false);
  expect(placeOf({ ...AP, radius: 40, extra: 1 } as any)).toEqual(AP);
});

test('a boundary is asked for once, then kept; a district is not taken for its city', async () => {
  const f = answer([{ category: 'boundary', addresstype: 'state_district', lat: '1', lon: '1', geojson: { type: 'Polygon', coordinates: [box] } }, { category: 'place', addresstype: 'city', lat: '16.5', lon: '80.6', geojson: { type: 'Point' } },
    { category: 'boundary', addresstype: 'local_authority', lat: '16.51', lon: '80.62', geojson: { type: 'MultiPolygon', coordinates: [[box]] } }]);
  const place = { kind: 'city' as const, name: 'Vijayawada, Andhra Pradesh', country: 'IN' };
  const want = { lat: 16.51, lon: 80.62, rings: [box.map(([x, y]) => [y, x])] };
  expect(await Promise.all([areaOf(place), areaOf(place)])).toEqual([want, want]);
  expect(await areaOf(place)).toEqual(want);
  expect(f).toHaveBeenCalledTimes(1);
  expect(String((f.mock.calls[0]![1]!.headers as any)['User-Agent'])).toContain('PuppyAds');
});

test('an unknown place is kept as unknown; a map that is down is not', async () => {
  answer([]);
  expect(await areaOf({ kind: 'city', name: 'Nowhere', country: null })).toBeNull();
  expect(await MapArea.countDocuments()).toBe(1);
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  answer({}, 503);
  await expect(areaOf({ kind: 'region', name: 'Kerala, India', country: 'IN' })).rejects.toThrow(/not available/);
  expect(await MapArea.countDocuments()).toBe(1);
});

test('pincodes: a pasted list is read, Meta gets them in their own list, and the map asks by the code', async () => {
  expect(pincodesIn('500038, 520001\n500038; 411001')).toEqual(['500038', '520001', '411001']);
  for (const no of ['', 'Hyderabad', '500038, Pune', '500 038']) expect(pincodesIn(no)).toEqual([]);
  expect(geoOf([{ key: 'IN:520001', radiusKm: null, kind: 'zip' }])).toEqual({ zips: [{ key: 'IN:520001' }] });
  const f = answer([{ category: 'place', addresstype: 'postcode', lat: '16.5', lon: '80.6', geojson: { type: 'Point' } }]);
  expect(await areaOf({ kind: 'zip', name: '520001', country: 'IN' })).toEqual({ lat: 16.5, lon: 80.6, rings: [] });
  const asked = new URL(String(f.mock.calls[0]![0])).searchParams;
  expect([asked.get('postalcode'), asked.get('countrycodes'), asked.get('q')]).toEqual(['520001', 'in', null]);
});
