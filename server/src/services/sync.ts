import { randomUUID } from 'node:crypto';
import { Account, AdMetric, Connection, Creative, Metric, type AccountDoc, type ConnectionDoc, type Id } from '../models';
import { ProviderError, providers, type Tokens } from '../providers';
import { linkAdCampaigns } from './crm';
import { open } from './crypto';
import { addDays, todayIn } from './dates';
import { demoAds, demoRows, type DemoCreative } from './demo';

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
    const adsError = await syncAds(account, connection, from, today);
    await Account.updateOne({ _id: account._id }, { syncState: 'ok', syncError: null, adsError, lastSyncedAt: new Date() });
  } catch (e) {
    const known = e instanceof ProviderError;
    await Account.updateOne({ _id: account._id }, { syncState: 'error', syncError: known ? e.message : 'Sync failed unexpectedly.' });
    if (known && e.kind === 'reconnect') await Connection.updateOne({ _id: account.connectionId }, { status: 'needs_reconnect' });
    throw e;
  }
}

/** Returns a message to show when ad details could not be read. Campaign numbers are already saved by then. */
async function syncAds(account: AccountDoc, connection: ConnectionDoc, campaignFrom: string, today: string): Promise<string | null> {
  try {
    // An account read before ads were read too gets its full history of ads the first time.
    const from = (await AdMetric.exists({ accountId: account._id })) ? campaignFrom : addDays(today, -FIRST_SYNC_DAYS);
    const data = account.isDemo
      ? demoAds(account.externalId, from, today, addDays(today, -1))
      : await providers[account.network].fetchAds(readTokens(connection), account, from, today,
        new Set(await Creative.distinct('creativeId', { accountId: account._id, imageType: { $ne: null } })));
    const syncId = randomUUID();
    if (data.rows.length) {
      await AdMetric.bulkWrite(data.rows.map(({ adId, date, ...rest }) => ({
        updateOne: {
          filter: { accountId: account._id, adId, date },
          update: { $set: { ...rest, tenantId: account.tenantId, syncId } },
          upsert: true,
        },
      })), { ordered: false });
    }
    await AdMetric.deleteMany({ accountId: account._id, date: { $gte: from, $lte: today }, syncId: { $ne: syncId } });
    if (data.rows.length) await linkAdCampaigns(account.tenantId);
    if (data.creatives.length) {
      await Creative.bulkWrite(data.creatives.map(({ creativeId, imageUrl, svg, ...rest }: DemoCreative) => ({
        updateOne: {
          filter: { accountId: account._id, creativeId },
          // A fresh link each time, because the old one may have expired. The saved picture stays.
          update: { $set: { ...rest, tenantId: account.tenantId, sourceUrl: imageUrl, ...(svg ? { image: Buffer.from(svg), imageType: 'image/svg+xml' } : {}) } },
          upsert: true,
        },
      })), { ordered: false });
    }
    await savePictures(account._id);
    return null;
  } catch (e) {
    if (!(e instanceof ProviderError)) console.warn(`[sync] ads for ${String(account._id)}: ${(e as Error).message}`);
    return e instanceof ProviderError ? e.message : 'Ad sets and ads could not be read this time.';
  }
}

// Only the networks' own picture servers, so a strange link cannot make the server fetch something else.
const PICTURE_HOSTS = ['fbcdn.net', 'facebook.com', 'fbsbx.com', 'googleusercontent.com', 'ggpht.com', 'googlesyndication.com', 'gstatic.com',
  'openai.com', 'oaiusercontent.com', 'oaistatic.com'];
const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_PICTURE = 3 * 1024 * 1024;

export async function downloadPicture(link: string): Promise<{ data: Buffer; type: string } | null> {
  let url = link;
  for (let hop = 0; hop < 4; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !PICTURE_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
      // Only the host name is logged: the rest of a picture link can carry a signed token.
      console.warn(`[pictures] not on the allowed list: ${u.protocol}//${u.hostname}`);
      return null;
    }
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return null;
      url = new URL(next, u).href;
      continue;
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!res.ok || !PICTURE_TYPES.includes(type) || Number(res.headers.get('content-length') ?? 0) > MAX_PICTURE) return null;
    const data = Buffer.from(await res.arrayBuffer());
    return data.length && data.length <= MAX_PICTURE ? { data, type } : null;
  }
  return null;
}

/** Copies each ad's picture once. A picture that failed is tried again after 6 hours. */
async function savePictures(accountId: Id): Promise<void> {
  const waiting = await Creative.find({
    accountId, sourceUrl: { $ne: null }, imageType: null,
    $or: [{ imageTriedAt: null }, { imageTriedAt: { $lt: new Date(Date.now() - 6 * 3600e3) } }],
  }).select('_id sourceUrl').limit(300);
  let next = 0;
  const worker = async () => {
    while (next < waiting.length) {
      const c = waiting[next++]!;
      const got = await downloadPicture(c.sourceUrl!).catch(() => null);
      await Creative.updateOne({ _id: c._id }, got ? { image: got.data, imageType: got.type, imageTriedAt: new Date() } : { imageTriedAt: new Date() });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

/** Everything read for these accounts, for when they are removed. */
export async function deleteAccountData(tenantId: Id, accountIds: Id[]): Promise<void> {
  await Promise.all([Metric, AdMetric, Creative].map((m) => (m as typeof Metric).deleteMany({ tenantId, accountId: { $in: accountIds } })));
}

export async function removeConnection(tenantId: Id, connectionId: Id): Promise<void> {
  const ids = (await Account.find({ tenantId, connectionId }).select('_id')).map((a) => a._id);
  // Accounts go first: nothing reads a metric whose account is gone.
  await Account.deleteMany({ tenantId, connectionId });
  await deleteAccountData(tenantId, ids);
  await Connection.deleteOne({ tenantId, _id: connectionId });
}

export async function removeDemo(tenantId: Id): Promise<void> {
  for (const c of await Connection.find({ tenantId, isDemo: true })) await removeConnection(tenantId, c._id);
}
