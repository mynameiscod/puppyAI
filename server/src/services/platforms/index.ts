import type { LiveNetwork } from '@puppy/shared';
import { meta } from './meta';
import { openai } from './openai';
import type { AdPlatform } from './types';

/** Platforms Puppy can create ads on. */
export const PLATFORMS: Partial<Record<LiveNetwork, AdPlatform>> = { meta, openai };
export * from './types';
