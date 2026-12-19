import { Queue, UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { env } from '../env';
import { Account, type Id } from '../models';
import { ProviderError } from '../providers';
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

export async function startWorker(): Promise<() => Promise<void>> {
  const worker = new Worker('ad-sync', async (job) => {
    if (job.name === 'hourly') {
      await queueSync((await Account.find({}).select('_id')).map((a) => a._id));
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
  await getQueue().upsertJobScheduler('hourly-sync', { pattern: '7 * * * *' }, { name: 'hourly', opts: { removeOnComplete: true, removeOnFail: true } });
  return async () => { await worker.close(); await queue?.close(); };
}
