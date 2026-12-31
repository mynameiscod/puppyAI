import type { EditCity } from '@puppy/shared';

/** Only the fields Puppy knows, always in the same order, so two lists can be compared as text. */
export const placeOf = (c: { key?: string | null; name?: string | null; radius?: number | null; kind?: string | null; country?: string | null; region?: string | null }): EditCity => ({
  key: c.key ?? '', name: c.name ?? '', radius: c.kind ? null : c.radius ?? null,
  ...(c.kind && { kind: c.kind as EditCity['kind'] }), ...(c.country && { country: c.country }), ...(c.region && { region: c.region }),
});

/** Cities, states and countries as the browser sends them. */
export const isPlaceList = (v: unknown, most: number, leastKm: number): boolean => Array.isArray(v) && v.length <= most && v.every((c) => c && typeof c.key === 'string'
  && [undefined, 'region', 'country'].includes(c.kind) && (c.kind === 'country' ? /^[A-Z]{2}$/ : /^\d{1,30}$/).test(c.key)
  && typeof c.name === 'string' && c.name.length <= 200
  && (c.radius === null || (!c.kind && Number.isInteger(c.radius) && c.radius >= leastKm && c.radius <= 80))
  && (c.country === undefined || (typeof c.country === 'string' && /^[A-Z]{2}$/.test(c.country))) && (c.region === undefined || (typeof c.region === 'string' && /^\d{1,30}$/.test(c.region))));

const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string): string => { try { return names.of(code) ?? code; } catch { return code; } };
