import path from 'node:path';
import { env } from '../env';
import type { AdDraftDoc } from '../models';

export const mediaPath = (d: Pick<AdDraftDoc, 'tenantId'>, file: string) => path.resolve(env.mediaDir, String(d.tenantId), file);
