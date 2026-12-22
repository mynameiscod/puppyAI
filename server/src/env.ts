import type { LiveNetwork } from '@puppy/shared';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Run "npm run setup" and check .env.`);
  return value;
}

/** Keys entered on the Setup page. They win over the ones in the environment. Filled by services/settings. */
export const savedKeys = new Map<string, string>();

export const env = {
  production: process.env.NODE_ENV === 'production',
  port: Number(process.env.API_PORT ?? 4100),
  appUrl: (process.env.APP_URL ?? 'http://localhost:5180').replace(/\/$/, ''),
  mongoUrl: process.env.MONGO_URL ?? 'mongodb://127.0.0.1:27018/puppyads',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
  jwtSecret: required('JWT_SECRET'),
  tokenKey: required('TOKEN_KEY'),
  metaVersion: process.env.META_API_VERSION || 'v27.0',
  googleVersion: process.env.GOOGLE_ADS_API_VERSION || 'v26',
  /** Copies of competitor pictures and videos. On the live server this is a volume that survives updates. */
  mediaDir: process.env.MEDIA_DIR || (process.env.NODE_ENV === 'production' ? '/app/media' : '../media'),
  key: (name: string) => savedKeys.get(name) ?? process.env[name]?.trim() ?? '',
};

// Over plain http, passwords and session cookies could be read on the way.
if (env.production && !/^https:\/\/|^http:\/\/localhost(:|$)/.test(env.appUrl)) throw new Error('APP_URL must start with https:// on a live site.');

const KEYS: Record<LiveNetwork, string[]> = {
  meta: ['META_APP_ID', 'META_APP_SECRET'],
  google: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN'],
  // Each advertiser brings its own key, so Puppy needs none.
  openai: [],
};
export const missingKeys = (network: LiveNetwork) => KEYS[network].filter((k) => !env.key(k));
export const redirectUri = (network: LiveNetwork) => `${env.appUrl}/api/oauth/${network}/callback`;
