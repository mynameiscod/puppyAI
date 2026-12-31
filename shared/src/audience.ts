/** Meta's placements and detailed audience, for the form, the edit window and the server alike. */
export const PLACEMENTS: readonly { platform: string; name: string; positions: readonly (readonly [id: string, name: string])[] }[] = [
  { platform: 'facebook', name: 'Facebook', positions: [['feed', 'Feed'], ['facebook_reels', 'Reels'], ['story', 'Stories'], ['marketplace', 'Marketplace'], ['search', 'Search results'], ['profile_feed', 'Profile feed'], ['right_hand_column', 'Right column on computers']] },
  { platform: 'instagram', name: 'Instagram', positions: [['stream', 'Feed'], ['reels', 'Reels'], ['story', 'Stories'], ['explore', 'Explore'], ['explore_home', 'Explore home'], ['ig_search', 'Search results'], ['profile_feed', 'Profile feed'], ['profile_reels', 'Profile reels']] },
  { platform: 'messenger', name: 'Messenger', positions: [['story', 'Stories']] },
  { platform: 'threads', name: 'Threads', positions: [['threads_stream', 'Feed']] },
  { platform: 'audience_network', name: 'Other apps and sites', positions: [['classic', 'Banners and full screen'], ['rewarded_video', 'Rewarded videos']] },
];
export type Devices = 'all' | 'mobile' | 'desktop';
/** `placements` are written as facebook.feed. None means Meta chooses. */
export interface AdWhere { placements: string[]; devices: Devices }
export const ANYWHERE: AdWhere = { placements: [], devices: 'all' };
/** What an owner who wants to choose starts with. */
export const USUAL_PLACEMENTS = ['facebook.feed', 'facebook.facebook_reels', 'facebook.story', 'instagram.stream', 'instagram.reels', 'instagram.story'];

/** Meta's own rules about which placement needs which. The first one that is broken, in plain words. */
export function placementProblem({ placements, devices }: AdWhere, goal?: 'leads' | 'traffic'): string | null {
  if (!placements.length) return null;
  const on = (...ids: string[]) => ids.some((id) => placements.includes(id)), only = (platform: string) => placements.every((p) => p.startsWith(`${platform}.`));
  if (only('audience_network')) return 'Other apps and sites cannot be used alone. Add a place on Facebook or Instagram.';
  if (on('facebook.story', 'messenger.story') && !on('facebook.feed', 'instagram.story')) return 'Stories on Facebook and Messenger also need Facebook Feed or Instagram Stories.';
  if (on('facebook.marketplace', 'facebook.search', 'facebook.profile_feed') && !on('facebook.feed')) return 'Marketplace, search results and profile feed on Facebook also need Facebook Feed.';
  if (on('threads.threads_stream') && !on('instagram.stream')) return 'Threads also needs Instagram Feed.';
  if (on('facebook.right_hand_column') && devices === 'mobile') return 'The right column shows only on computers. Untick it, or choose all devices.';
  if (on('facebook.right_hand_column') && goal === 'leads') return 'The right column cannot show a lead form ad. Untick it.';
  return null;
}

/** The kinds of detail Meta lets an ad aim at, by the name of Meta's own field. */
export const DETAIL_KINDS = {
  interests: 'Interest', behaviors: 'Behaviour', education_majors: 'Field of study', education_schools: 'School or college', work_positions: 'Job title', work_employers: 'Employer',
  industries: 'Industry', life_events: 'Life event', family_statuses: 'Family', income: 'Income',
} as const;
export type DetailKind = keyof typeof DETAIL_KINDS;
export interface AdDetail { id: string; name: string; kind: DetailKind }
/** From and to, as Meta estimates it. */
export interface AdDetailDto extends AdDetail { least: number | null; most: number | null }
/** People who match any of `details`, and who also have any of the `education` levels. Empty means everyone. */
export interface AdWho { details: AdDetail[]; education: number[] }
export const ANYONE: AdWho = { details: [], education: [] };
export const DETAILS_MOST = 200;
/** Meta's numbers for education, lowest first. */
export const EDUCATION: readonly (readonly [id: number, name: string])[] = [
  [13, 'Some high school'], [1, 'In high school'], [4, 'Finished high school'], [2, 'In college'], [5, 'Some college'], [6, 'Associate degree'], [3, 'College graduate'],
  [7, 'In graduate school'], [8, 'Some graduate school'], [9, "Master's degree"], [10, 'Professional degree'], [11, 'Doctorate'], [12, 'Not given'],
];
/** With Advantage+ audience Meta takes a youngest age of 18 to 25, and no oldest age. */
export const ADVANTAGE_AGES = { least: 18, youngest: 25, oldest: 65 } as const;
export const advantageAgesOk = (min: number, max: number) => min >= ADVANTAGE_AGES.least && min <= ADVANTAGE_AGES.youngest && max === ADVANTAGE_AGES.oldest;
