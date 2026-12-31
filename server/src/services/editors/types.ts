import type { ControlLevel, EditChanges, EditDto } from '@puppy/shared';
import type { Located } from '../control';

/** The part of an EditDto that comes from the network. */
export type Now = Pick<EditDto, 'state' | 'name' | 'dailyBudget' | 'totalBudget' | 'ends' | 'endDate' | 'places' | 'hints' | 'bid' | 'audience' | 'card' | 'note'>;
export interface Read { at: Located; raw: any; now: Now }
/** A line for each change, for the activity list. `send` makes them. Nothing is sent before it is called. */
export interface Change { said: string[]; review: boolean; send(): Promise<void> }

/** How one network is read and changed. Everything it answers is safe to show to the owner. */
export interface Editor {
  word: Record<ControlLevel, string>;
  read(at: Located, level: ControlLevel): Promise<{ raw: any; now: Now }>;
  plan(level: ControlLevel, ask: EditChanges, read: Read): Change;
}

export const NOTHING: Now = { state: 'closed', name: '', dailyBudget: null, totalBudget: null, ends: false, endDate: null, places: null, hints: null, bid: null, audience: null, card: null, note: null };
export const differs = (a: unknown, b: unknown) => a !== undefined && JSON.stringify(a) !== JSON.stringify(b);
