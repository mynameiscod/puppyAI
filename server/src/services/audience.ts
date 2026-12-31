import { ANYONE, ANYWHERE, DETAIL_KINDS, DETAILS_MOST, EDUCATION, PLACEMENTS, type AdDetail, type AdWhere, type AdWho, type DetailKind } from '@puppy/shared';

const has = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object';
export const isWhere = (v: unknown): boolean => has(v) && ['all', 'mobile', 'desktop'].includes(v.devices)
  && Array.isArray(v.placements) && v.placements.length <= 60 && v.placements.every((p: unknown) => typeof p === 'string' && /^[a-z_]{2,40}\.[a-z_]{2,40}$/.test(p));
export const isWho = (v: unknown): boolean => has(v) && Array.isArray(v.details) && v.details.length <= DETAILS_MOST
  && v.details.every((d: any) => has(d) && typeof d.id === 'string' && /^\d{1,30}$/.test(d.id) && typeof d.name === 'string' && d.name.length <= 200 && typeof d.kind === 'string' && Object.hasOwn(DETAIL_KINDS, d.kind))
  && Array.isArray(v.education) && v.education.length <= EDUCATION.length && v.education.every((n: unknown) => EDUCATION.some(([id]) => id === n));
/** Only the fields Puppy knows, always in the same order. */
export const whereOf = (v: any): AdWhere => ({ placements: [...new Set<string>(v?.placements ?? [])], devices: v?.devices ?? 'all' });
export const whoOf = (v: any): AdWho => ({ details: (v?.details ?? []).map((d: any): AdDetail => ({ id: d.id, name: d.name, kind: d.kind })), education: [...new Set<number>(v?.education ?? [])] });

const FIELD = /^[a-z_]+_positions$/;
const byPlatform = (placements: string[]) => {
  const out = new Map<string, string[]>();
  for (const p of placements) { const [platform, position] = p.split('.') as [string, string]; out.set(platform, [...(out.get(platform) ?? []), position]); }
  return out;
};
/** Puts the placements into Meta's targeting. A platform whose positions did not change keeps what it had. */
export function putWhere(targeting: Record<string, any>, where: AdWhere): void {
  const had = readWhere(targeting), before = { ...targeting };
  for (const k of Object.keys(targeting)) if (FIELD.test(k)) delete targeting[k];
  delete targeting.publisher_platforms; delete targeting.device_platforms;
  const now = byPlatform(where.placements), then = byPlatform(had.placements);
  if (now.size) targeting.publisher_platforms = [...now.keys()];
  for (const [platform, positions] of now) {
    const field = `${platform}_positions`, same = [...positions].sort().join() === [...(then.get(platform) ?? [])].sort().join();
    if (!same) targeting[field] = positions; else if (before[field]) targeting[field] = before[field];
  }
  if (where.devices !== 'all') targeting.device_platforms = [where.devices];
}
export function readWhere(t: any): AdWhere {
  const positionsOf = (platform: string): string[] => t?.[`${platform}_positions`] ?? PLACEMENTS.find((p) => p.platform === platform)?.positions.map(([id]) => id) ?? [];
  const chosen: string[] = t?.publisher_platforms?.length ? t.publisher_platforms : Object.keys(t ?? {}).some((k) => FIELD.test(k)) ? PLACEMENTS.map((p) => p.platform) : [];
  const devices = t?.device_platforms ?? [];
  if (!chosen.length && devices.length !== 1) return ANYWHERE;
  return { placements: chosen.flatMap((p) => positionsOf(p).map((x) => `${p}.${x}`)), devices: devices.length === 1 && ['mobile', 'desktop'].includes(devices[0]) ? devices[0] : 'all' };
}

/** Everyone in one group matches any of it. A second group narrows the first. */
export function putWho(targeting: Record<string, any>, who: AdWho): void {
  delete targeting.flexible_spec; delete targeting.education_statuses;
  const group: Record<string, { id: string; name: string }[]> = {};
  for (const { id, name, kind } of who.details) (group[kind] ??= []).push({ id, name });
  const groups = [...(who.details.length ? [group] : []), ...(who.education.length ? [{ education_statuses: who.education }] : [])];
  if (groups.length) targeting.flexible_spec = groups;
}
/** Null when it is built in a way Puppy does not show, so nothing in it gets lost. */
export function readWho(t: any): AdWho | null {
  if (Object.keys(DETAIL_KINDS).some((k) => t?.[k]?.length)) return null;
  const groups: Record<string, any>[] = (t?.flexible_spec ?? []).filter((g: any) => Object.keys(g ?? {}).length);
  const isSchool = (g: Record<string, any>) => Object.keys(g).join() === 'education_statuses';
  const levels = [...(t?.education_statuses?.length ? [t.education_statuses] : []), ...groups.filter(isSchool).map((g) => g.education_statuses)], rest = groups.filter((g) => !isSchool(g));
  if (levels.length > 1 || rest.length > 1 || rest.some((g) => Object.keys(g).some((k) => !Object.hasOwn(DETAIL_KINDS, k)))) return null;
  const details = Object.entries(rest[0] ?? {}).flatMap(([kind, items]) => (items as any[]).map((d): AdDetail => ({ id: String(d.id ?? d), name: String(d.name ?? d.id ?? d), kind: kind as DetailKind })));
  const who = { details, education: (levels[0] ?? []).map(Number) };
  return !details.length && !who.education.length ? ANYONE : isWho(who) ? who : null;
}
