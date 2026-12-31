import type { EditCity } from '@puppy/shared';

/** Meta's own limit for cities. */
export const PLACES_MOST = 250;
/** Only the fields Puppy knows, always in the same order, so two lists can be compared as text. */
export const placeOf = (c: { key?: string | null; name?: string | null; radius?: number | null; kind?: string | null; country?: string | null; region?: string | null; city?: string | null }): EditCity => ({
  key: c.key ?? '', name: c.name ?? '', radius: c.kind ? null : c.radius ?? null,
  ...(c.kind && { kind: c.kind as EditCity['kind'] }), ...(c.country && { country: c.country }), ...(c.region && { region: c.region }), ...(c.city && { city: c.city }),
});

/** Meta writes a pincode as IN:500038. */
const KEYS = { city: /^\d{1,30}$/, region: /^\d{1,30}$/, country: /^[A-Z]{2}$/, zip: /^[A-Z]{2}:[A-Za-z0-9 -]{1,16}$/ };
const optional = (v: unknown, shape: RegExp) => v === undefined || (typeof v === 'string' && shape.test(v));
/** Cities, states, countries and pincodes as the browser sends them. */
export const isPlaceList = (v: unknown, most: number, leastKm: number): boolean => Array.isArray(v) && v.length <= most && v.every((c) => c && typeof c.key === 'string'
  && [undefined, 'region', 'country', 'zip'].includes(c.kind) && KEYS[(c.kind ?? 'city') as keyof typeof KEYS].test(c.key)
  && typeof c.name === 'string' && c.name.length <= 200
  && (c.radius === null || (!c.kind && Number.isInteger(c.radius) && c.radius >= leastKm && c.radius <= 80))
  && optional(c.country, KEYS.country) && optional(c.region, KEYS.region) && optional(c.city, KEYS.city));

const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string): string => { try { return names.of(code) ?? code; } catch { return code; } };
