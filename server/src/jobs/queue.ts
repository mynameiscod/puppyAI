import type { LiveNetwork } from '@puppy/shared';
import { Queue, UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { Types } from 'mongoose';
import { env } from '../env';
import { Account, Crm, Watch, type Id } from '../models';
import { POLL_DELAY, runCalls } from '../services/calls';
import { syncCrm } from '../services/crm';
import { checkAlerts, emailAlerts, sendBriefIfDue } from '../services/performance';
import { ProviderError } from '../providers';
import { runCompetitors, saveMedia } from '../services/competitors';
import { writeIdeas } from '../services/ideas';
import { checkReviews, prepareMedia, publishDraft } from '../services/publish';
import { syncAccount } from '../services/sync';

const url = new URL(env.redisUrl);
const connection: ConnectionOptions = {
  host: url.hostname, port: Number(url.port || 6379), db: Number(url.pathname.slice(1) || 0),
  ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
  ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
  maxRetriesPerRequest: null,
};

let queue: Queue | undefined;
const getQueue = () => (queue ??= new Queue('ad-sync', { connection }));

/** The client waits for Redis to come back instead of failing, so the check needs its own time limit. */
export const queueReady = (): Promise<boolean> => Promise.race([
  getQueue().count().then(() => true, () => false),
  new Promise<boolean>((resolve) => { setTimeout(resolve, 2000, false).unref(); }),
]);

export async function queueSync(accountIds: Id[]): Promise<void> {
  await Account.updateMany({ _id: { $in: accountIds }, syncState: { $ne: 'syncing' } }, { syncState: 'queued' });
  // The job id makes a second click while one is waiting or running a no-op.
  await getQueue().addBulk(accountIds.map((id) => ({
    name: 'account', data: { accountId: String(id) },
    opts: { jobId: `account-${id}`, attempts: 4, backoff: { type: 'exponential', delay: 15_000 }, removeOnComplete: true, removeOnFail: true },
  })));
}

export async function queueCompetitors(tenantId: Id): Promise<void> {
  // One run per workspace at a time. A second request while it waits is a no-op.
  await getQueue().add('competitors', { tenantId: String(tenantId) }, { jobId: `competitors-${tenantId}`, attempts: 2, backoff: { type: 'fixed', delay: 600_000 }, removeOnComplete: true, removeOnFail: true });
}

export async function queueCrm(tenantId: Id): Promise<void> {
  await getQueue().add('crm', { tenantId: String(tenantId) }, { jobId: `crm-${tenantId}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

/** Call recordings: read the CRM's list of calls, collect what Sarvam finished, send the next batch. A check while Sarvam works carries no read. */
export async function queueCalls(tenantId: Id, read = true, delay = 0): Promise<void> {
  // A check has its own id for each 2-minute slot: a job cannot add itself again under the id it is running with.
  const jobId = read ? `calls-${tenantId}` : `calls-check-${tenantId}-${Math.floor((Date.now() + delay) / POLL_DELAY)}`;
  await getQueue().add('calls', { tenantId: String(tenantId), read }, { jobId, delay, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

/** Every hour, after the sync: alerts, the morning brief, and a fresh read of the CRM every 6 hours. */
export async function runPerformance(now = new Date()): Promise<void> {
  for (const tenantId of await Account.distinct('tenantId')) {
    // First, so an ad Meta has just refused is in this hour's alerts. Its failure never stops the alerts.
    await checkReviews(tenantId).catch((e) => console.error(`[publish] reviews ${tenantId}: ${(e as Error).message}`));
    try {
      await emailAlerts(tenantId, await checkAlerts(tenantId, now));
      await sendBriefIfDue(tenantId, now);
    } catch (e) {
      console.error(`[performance] ${tenantId}: ${(e as Error).message}`);
    }
  }
  const stale = await Crm.find({ provider: 'custom_api', $or: [{ lastSyncAt: null }, { lastSyncAt: { $lt: new Date(now.getTime() - 6 * 3600_000) } }] });
  for (const c of stale) await queueCrm(c.tenantId);
  for (const c of await Crm.find({ provider: 'custom_api', 'calls.url': { $nin: ['', null] } }).select('tenantId')) await queueCalls(c.tenantId);
}

export async function queueIdeas(setId: Id): Promise<void> {
  // Never retried by the queue: each try is paid, and a failure is shown to the owner instead.
  await getQueue().add('ideas', { setId: String(setId) }, { jobId: `ideas-${setId}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

export async function queuePublish(draftId: Id, network: LiveNetwork): Promise<void> {
  // Never retried by the queue: each try touches a real ad account, and a failure is shown to the owner instead.
  await getQueue().add('publish', { draftId: String(draftId), network }, { jobId: `publish-${draftId}-${network}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

/** Sends only the picture or video to the ad account's media library, so Meta can show a preview before approval. */
export async function queueMedia(draftId: Id): Promise<void> {
  await getQueue().add('draft-media', { draftId: String(draftId) }, { jobId: `draft-media-${draftId}`, attempts: 1, removeOnComplete: true, removeOnFail: true });
}

export async function startWorker(): Promise<() => Promise<void>> {
  const worker = new Worker('ad-sync', async (job) => {
    if (job.name === 'hourly') {
      await queueSync((await Account.find({}).select('_id')).map((a) => a._id));
      return;
    }
    if (job.name === 'daily-competitors') {
      for (const tenantId of await Watch.distinct('tenantId')) await queueCompetitors(tenantId);
      return;
    }
    // Copies pictures and videos still missing, without a paid search.
    if (job.name === 'competitor-media') {
      await saveMedia(new Types.ObjectId(String(job.data.tenantId)));
      return;
    }
    if (job.name === 'performance') {
      await runPerformance();
      return;
    }
    if (job.name === 'crm') {
      await syncCrm(new Types.ObjectId(String(job.data.tenantId)));
      return;
    }
    if (job.name === 'calls') {
      const tenantId = new Types.ObjectId(String(job.data.tenantId));
      if (await runCalls(tenantId, new Date(), job.data.read !== false)) await queueCalls(tenantId, false, POLL_DELAY);
      return;
    }
    if (job.name === 'ideas') {
      await writeIdeas(new Types.ObjectId(String(job.data.setId)));
      return;
    }
    if (job.name === 'publish') {
      await publishDraft(new Types.ObjectId(String(job.data.draftId)), job.data.network);
      return;
    }
    if (job.name === 'draft-media') {
      await prepareMedia(new Types.ObjectId(String(job.data.draftId)));
      return;
    }
    if (job.name === 'competitors') {
      await runCompetitors(new Types.ObjectId(String(job.data.tenantId)));
      return;
    }
    try {
      await syncAccount(job.data.accountId);
    } catch (e) {
      if (e instanceof ProviderError && e.kind !== 'temporary') throw new UnrecoverableError(e.message);
      throw e;
    }
  }, { connection, concurrency: 3 });
  worker.on('failed', (job, e) => console.warn(`[sync] ${job?.id} failed: ${e.message}`));
  worker.on('error', (e) => console.error(`[sync] worker: ${e.message}`));
  // 02:15 in India, when nobody is looking and the hourly sync is quiet.
  await getQueue().upsertJobScheduler('daily-competitors', { pattern: '45 20 * * *' }, { name: 'daily-competitors', opts: { removeOnComplete: true, removeOnFail: true } });
  // 13 minutes after the hourly sync starts, so yesterday's numbers are in.
  await getQueue().upsertJobScheduler('hourly-performance', { pattern: '20 * * * *' }, { name: 'performance', opts: { removeOnComplete: true, removeOnFail: true } });
  await getQueue().upsertJobScheduler('hourly-sync', { pattern: '7 * * * *' }, { name: 'hourly', opts: { removeOnComplete: true, removeOnFail: true } });
  return async () => { await worker.close(); await queue?.close(); };
}
