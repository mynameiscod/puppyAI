import { randomUUID } from 'node:crypto';
import { Account, Connection, Metric, type ConnectionDoc, type Id } from '../models';
import { ProviderError, providers, type Tokens } from '../providers';
import { open } from './crypto';
import { addDays, todayIn } from './dates';
import { demoRows } from './demo';

const FIRST_SYNC_DAYS = 90;
// Networks keep correcting recent days as late conversions arrive, so re-read a month each time.
const RESYNC_DAYS = 28;

export const tokenContext = (c: { tenantId: unknown; network: string }) => `${String(c.tenantId)}:${c.network}`;
export const readTokens = (c: ConnectionDoc): Tokens => {
  if (!c.sealedToken) throw new ProviderError('reconnect', 'Access is missing. Reconnect to continue.');
  return JSON.parse(open(c.sealedToken, tokenContext(c)));
};

export async function syncAccount(accountId: string): Promise<void> {
  const account = await Account.findByIdAndUpdate(accountId, { syncState: 'syncing' }, { returnDocument: 'after' });
  if (!account) return;
  const today = todayIn(account.timezone);
  const gap = account.lastSyncedAt ? Math.ceil((Date.now() - account.lastSyncedAt.getTime()) / 864e5) + 3 : FIRST_SYNC_DAYS;
  const from = addDays(today, -Math.min(FIRST_SYNC_DAYS, Math.max(RESYNC_DAYS, gap)));

  try {
    const connection = await Connection.findOne({ _id: account.connectionId, tenantId: account.tenantId }).select('+sealedToken');
    if (!connection) throw new ProviderError('reconnect', 'The login for this account was removed.');
    const rows = account.isDemo
      ? demoRows(account.externalId, from, today, addDays(today, -1))
      : await providers[account.network].fetchDaily(readTokens(connection), account, from, today);

    const syncId = randomUUID();
    if (rows.length) {
      await Metric.bulkWrite(rows.map(({ campaignId, date, ...rest }) => ({
        updateOne: {
          filter: { accountId: account._id, campaignId, date },
          update: { $set: { ...rest, tenantId: account.tenantId, syncId } },
          upsert: true,
        },
      })), { ordered: false });
    }
    // A day the network no longer reports was corrected to nothing. Keeping it would overstate spend.
    await Metric.deleteMany({ accountId: account._id, date: { $gte: from, $lte: today }, syncId: { $ne: syncId } });
    await Account.updateOne({ _id: account._id }, { syncState: 'ok', syncError: null, lastSyncedAt: new Date() });
  } catch (e) {
    const known = e instanceof ProviderError;
    await Account.updateOne({ _id: account._id }, { syncState: 'error', syncError: known ? e.message : 'Sync failed unexpectedly.' });
    if (known && e.kind === 'reconnect') await Connection.updateOne({ _id: account.connectionId }, { status: 'needs_reconnect' });
    throw e;
  }
}

export async function removeConnection(tenantId: Id, connectionId: Id): Promise<void> {
  const ids = (await Account.find({ tenantId, connectionId }).select('_id')).map((a) => a._id);
  // Accounts go first: nothing reads a metric whose account is gone.
  await Account.deleteMany({ tenantId, connectionId });
  await Metric.deleteMany({ tenantId, accountId: { $in: ids } });
  await Connection.deleteOne({ tenantId, _id: connectionId });
}

export async function removeDemo(tenantId: Id): Promise<void> {
  for (const c of await Connection.find({ tenantId, isDemo: true })) await removeConnection(tenantId, c._id);
}
