import { ANYONE, ANYWHERE, placementProblem, USUAL_PLACEMENTS, type AdWho } from '@puppy/shared';
import { isWhere, isWho, putWhere, putWho, readWhere, readWho } from '../src/services/audience';

const put = (where: Parameters<typeof putWhere>[1], t: Record<string, any> = {}) => { putWhere(t, where); return t; };
const JAVA = { id: '600', name: 'Java', kind: 'interests' as const }, DEV = { id: '700', name: 'Developer', kind: 'work_positions' as const };

test('placements are written for Meta and read back; automatic sends nothing', () => {
  expect(put(ANYWHERE)).toEqual({});
  expect(put({ placements: [], devices: 'mobile' })).toEqual({ device_platforms: ['mobile'] });
  const own = { placements: ['facebook.feed', 'instagram.stream', 'instagram.reels'], devices: 'desktop' as const };
  const t = put(own);
  expect(t).toEqual({ publisher_platforms: ['facebook', 'instagram'], facebook_positions: ['feed'], instagram_positions: ['stream', 'reels'], device_platforms: ['desktop'] });
  expect(readWhere(t)).toEqual(own);
  expect(put(ANYWHERE, t)).toEqual({});
  expect(readWhere({ age_min: 18, device_platforms: ['mobile', 'desktop'] })).toEqual(ANYWHERE);
});

test('what was set in Meta itself is kept: a platform without positions, and positions Puppy does not list', () => {
  const t = { publisher_platforms: ['facebook', 'whatsapp', 'messenger'], facebook_positions: ['feed', 'instream_video'], whatsapp_positions: ['status'], age_min: 20 };
  const now = readWhere(t);
  expect(now.placements).toEqual(['facebook.feed', 'facebook.instream_video', 'whatsapp.status', 'messenger.story']);
  expect(put({ ...now, devices: 'mobile' }, structuredClone(t))).toEqual({ ...t, device_platforms: ['mobile'] });
});

test('Meta’s rules between placements are told before anything is sent', () => {
  const of = (...placements: string[]) => placementProblem({ placements, devices: 'all' });
  expect(of()).toBeNull(); expect(of(...USUAL_PLACEMENTS)).toBeNull();
  expect(of('audience_network.classic')).toMatch(/alone/); expect(of('facebook.story')).toMatch(/Stories/); expect(of('facebook.story', 'instagram.story')).toBeNull();
  expect(of('facebook.marketplace', 'instagram.stream')).toMatch(/Marketplace/); expect(of('threads.threads_stream', 'facebook.feed')).toMatch(/Threads/);
  expect(placementProblem({ placements: ['facebook.right_hand_column'], devices: 'mobile' })).toMatch(/computers/);
  expect(placementProblem({ placements: ['facebook.right_hand_column'], devices: 'all' }, 'leads')).toMatch(/lead form/);
});

test('details match any of them, education narrows them, and both are read back', () => {
  const who: AdWho = { details: [JAVA, DEV], education: [3, 9] }, t: Record<string, any> = { age_min: 20 };
  putWho(t, who);
  expect(t).toEqual({ age_min: 20, flexible_spec: [{ interests: [{ id: '600', name: 'Java' }], work_positions: [{ id: '700', name: 'Developer' }] }, { education_statuses: [3, 9] }] });
  expect(readWho(t)).toEqual(who);
  expect(readWho({ education_statuses: [3] })).toEqual({ details: [], education: [3] });
  putWho(t, ANYONE);
  expect(t).toEqual({ age_min: 20 }); expect(readWho(t)).toEqual(ANYONE);
  // Built in another way: not shown, so nothing gets lost.
  for (const other of [{ flexible_spec: [{ interests: [JAVA] }, { behaviors: [JAVA] }] }, { interests: [JAVA] }, { flexible_spec: [{ interests: [JAVA], education_statuses: [3] }] }, { flexible_spec: [{ custom_audiences: [{ id: '1' }] }] }]) expect(readWho(other)).toBeNull();
});

test('only sound choices are taken', () => {
  expect(isWhere({ placements: USUAL_PLACEMENTS, devices: 'all' })).toBe(true); expect(isWho({ details: [JAVA], education: [3] })).toBe(true);
  for (const bad of [null, {}, { placements: ['feed'], devices: 'all' }, { placements: [{ $ne: 1 }], devices: 'all' }, { placements: [], devices: 'tv' }]) expect(isWhere(bad)).toBe(false);
  for (const bad of [null, { details: [], education: [99] }, { details: [{ ...JAVA, kind: 'toString' }], education: [] }, { details: [{ ...JAVA, id: 'x' }], education: [] }]) expect(isWho(bad)).toBe(false);
});
