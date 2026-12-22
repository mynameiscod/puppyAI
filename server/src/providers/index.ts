import type { LiveNetwork } from '@puppy/shared';
import { google } from './google';
import { meta } from './meta';
import { openai } from './openai';
import type { AdProvider } from './types';

export const providers: Record<LiveNetwork, AdProvider> = { meta, google, openai };
export * from './types';
