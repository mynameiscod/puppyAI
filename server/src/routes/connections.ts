import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { body, param, query, validationResult } from 'express-validator';
import { connectsWithKey, isLiveNetwork, LIVE_NETWORKS, networkName, NETWORKS, type ActivityDto, type AvailableAccountsDto, type ConnectionDto, type Health, type NetworkDto } from '@puppy/shared';
import { env, missingKeys } from '../env';
import { queueSync } from '../jobs/queue';
import { canCreateAds, requireAdCreator, requireOwner, requireUser, type Session } from '../middleware/auth';
import { Account, Activity, AdMetric, Connection, Creative, logActivity, OAuthState, type ConnectionDoc, type Id, type OAuthStateDoc } from '../models';
import { ProviderError, providers } from '../providers';
import type { Grant } from '../providers/types';
import { seal } from '../services/crypto';
import { buildAds } from '../services/ads';
import { buildDashboard, toAccountDto } from '../services/dashboard';
import { DEMO_ACCOUNTS } from '../services/demo';
import { deleteAccountData, readTokens, removeConnection, removeDemo, tokenContext } from '../services/sync';

export const api = Router();
export const oauth = Router();
const me = (req: Request) => req.session as Session;
const validId = param('id').isMongoId();

async function useAccounts(connection: ConnectionDoc, externalIds: string[], actor: string): Promise<void> {
  const { tenantId } = connection;
  const chosen = connection.available.filter((a) => externalIds.includes(a.externalId!));
  await removeDemo(tenantId);
  const dropped = await Account.find({ tenantId, connectionId: connection._id, externalId: { $nin: chosen.map((a) => a.externalId!) } });
  await Account.deleteMany({ _id: { $in: dropped.map((a) => a._id) } });
  await deleteAccountData(tenantId, dropped.map((a) => a._id));
  const saved = await Promise.all(chosen.map((a) => Account.findOneAndUpdate(
    { tenantId, network: connection.network, externalId: a.externalId! },
    {
      name: a.name!, currency: a.currency!, timezone: a.timezone!, health: a.health!, healthNote: a.healthNote!,
      managerId: a.managerId ?? null, connectionId: connection._id,
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  )));
  await Connection.updateOne({ _id: connection._id }, { status: 'connected' });
  await queueSync(saved.map((a) => a._id));
  await logActivity(tenantId, actor, `Connected ${saved.length} ${networkName(connection.network)} ${saved.length === 1 ? 'account' : 'accounts'}`);
}

/** The ad creation sign-in: gives one existing connection a new key. It never creates a connection. Returns the page to open next. */
async function finishPublish(grant: Grant, saved: OAuthStateDoc, actor: string): Promise<string> {
  const { tenantId } = saved;
  const connection = await Connection.findOne({ _id: saved.connectionId, tenantId, network: 'meta', isDemo: false });
  if (!connection) return '/networks?problem=expired';
  // Another person's key would silently swap whose ad accounts this connection reads.
  if (connection.externalUserId !== grant.externalUserId) return '/networks?problem=other_login';
  const hasAccounts = await Account.exists({ tenantId, connectionId: connection._id });
  const canPublish = !!grant.canPublish;
  await Connection.updateOne({ _id: connection._id }, {
    status: hasAccounts ? 'connected' : 'choose_accounts', tokenExpiresAt: grant.expiresAt,
    sealedToken: seal(JSON.stringify(grant.tokens), tokenContext({ tenantId, network: connection.network })),
    grantedScopes: grant.grantedScopes ?? [], canPublish,
  });
  if (!canPublish) return '/networks?problem=publish_permission';
  await logActivity(tenantId, actor, `Turned on ad creation for ${networkName(connection.network)} (${connection.login})`);
  return '/networks';
}

oauth.get('/:network/callback', async (req, res) => {
  const back = (path: string) => res.redirect(303, path);
  const { network } = req.params;
  const { state, code, error } = req.query;
  // Consumed before anything else: a state works once, and only for the person who started it.
  const saved = typeof state === 'string' ? ((await OAuthState.findOneAndDelete({ _id: state })) as unknown as OAuthStateDoc | null) : null;
  const session = req.session;
  if (!session) return back('/signin');
  if (!isLiveNetwork(network) || !saved || saved.network !== network || saved.expiresAt < new Date()
    || !saved.userId.equals(session.userId) || !saved.tenantId.equals(session.tenantId) || session.role !== 'owner') {
    return back('/networks?problem=expired');
  }
  const publishing = saved.purpose === 'publish';
  if (publishing && !canCreateAds(session)) return back('/networks?problem=expired');
  if (error || typeof code !== 'string') return back(`/networks?problem=${publishing ? 'publish_cancelled' : 'cancelled'}`);
  const { tenantId, name } = session;
  const exchange = providers[network].exchange;
  if (!exchange) return back('/networks?problem=failed');
  try {
    const grant = await exchange(code);
    if (publishing) return back(await finishPublish(grant, saved, name));
    const existing = await Connection.findOne({ tenantId, network, externalUserId: grant.externalUserId });
    const accounts = existing ? await Account.find({ tenantId, connectionId: existing._id }) : [];
    const connection = (await Connection.findOneAndUpdate(
      { tenantId, network, externalUserId: grant.externalUserId },
      {
        login: grant.login, status: accounts.length ? 'connected' : 'choose_accounts', tokenExpiresAt: grant.expiresAt, available: [], warnings: [],
        sealedToken: seal(JSON.stringify(grant.tokens), tokenContext({ tenantId, network })), connectedAt: new Date(),
        // A normal sign-in can end ad creation if the permission is gone, but never turns it on.
        ...(grant.grantedScopes && { grantedScopes: grant.grantedScopes, canPublish: !!existing?.canPublish && !!grant.canPublish }),
      },
      { upsert: true, returnDocument: 'after' },
    )) as ConnectionDoc;
    await logActivity(tenantId, name, `Signed in to ${networkName(network)} as ${grant.login}`);
    if (accounts.length) {
      await queueSync(accounts.map((a) => a._id));
      return back('/');
    }
    try {
      const found = await providers[network].listAccounts(grant.tokens);
      connection.set({ available: found.accounts, warnings: found.warnings });
      await connection.save();
    } catch (e) {
      // The sign-in itself worked. The next page asks again and explains the problem.
      if (!(e instanceof ProviderError)) throw e;
    }
    const only = connection.available.length === 1 && !connection.warnings.length ? connection.available[0] : undefined;
    if (only) {
      // Nothing to choose between, so go straight to the numbers.
      await useAccounts(connection, [only.externalId!], name);
      return back('/');
    }
    back(`/connections/${connection._id}/accounts`);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    console.warn(`[oauth] ${network}: ${e.message}`);
    back(`/networks?problem=${e.kind === 'permission' ? 'permission' : 'failed'}`);
  }
});

api.use(requireUser);

api.get('/networks', (_req, res) => {
  res.json(NETWORKS.map((n): NetworkDto => {
    const missing = isLiveNetwork(n.id) ? missingKeys(n.id) : [];
    return { ...n, configured: isLiveNetwork(n.id) && !missing.length, missingKeys: env.production ? [] : missing };
  }));
});

api.get('/connections', async (req, res) => {
  const { tenantId } = me(req);
  const [connections, accounts] = await Promise.all([
    Connection.find({ tenantId }).sort({ connectedAt: 1 }), Account.find({ tenantId }).sort({ name: 1 }),
  ]);
  res.json(connections.map((c): ConnectionDto => ({
    id: String(c._id), network: c.network, status: c.status, login: c.login, isDemo: c.isDemo, canPublish: c.canPublish, canControl: c.canControl,
    tokenExpiresAt: c.tokenExpiresAt?.toISOString() ?? null, connectedAt: c.connectedAt.toISOString(),
    accounts: accounts.filter((a) => a.connectionId.equals(c._id)).map(toAccountDto),
  })));
});

api.post('/connections/:network/start', requireOwner, async (req, res) => {
  const { network } = req.params;
  if (!isLiveNetwork(network)) return void res.status(404).json({ error: 'This network cannot be connected yet.' });
  const authUrl = providers[network].authUrl;
  if (!authUrl) return void res.status(400).json({ error: `${networkName(network)} is connected with a key, not a sign-in.` });
  if (missingKeys(network).length) return void res.status(409).json({ error: `${networkName(network)} sign-in is not available yet.` });
  const state = randomBytes(32).toString('base64url');
  const { tenantId, userId } = me(req);
  await OAuthState.create({ _id: state, tenantId, userId, network, expiresAt: new Date(Date.now() + 10 * 60_000) });
  res.json({ url: authUrl(state) });
});

/** Only Puppy admins until ad creation is opened in Setup: before Meta approves the new permissions, customers cannot grant them. */
api.post('/connections/meta/publish/start', requireAdCreator, body('connectionId').isString().isMongoId(), async (req, res) => {
  const { tenantId, userId } = me(req);
  const connection = validationResult(req).isEmpty()
    ? await Connection.findOne({ _id: req.body.connectionId, tenantId, network: 'meta', isDemo: false }) : null;
  if (!connection) return void res.status(404).json(notFound);
  if (connection.status === 'needs_reconnect') return void res.status(409).json({ error: 'Reconnect this Meta login first.' });
  if (missingKeys('meta').length) return void res.status(409).json({ error: `${networkName('meta')} sign-in is not available yet.` });
  const state = randomBytes(32).toString('base64url');
  await OAuthState.create({
    _id: state, tenantId, userId, network: 'meta', purpose: 'publish', connectionId: connection._id, expiresAt: new Date(Date.now() + 10 * 60_000),
  });
  res.json({ url: providers.meta.publishAuthUrl!(state) });
});

/**
 * Networks without a sign-in for other tools (ChatGPT Ads): the owner pastes a key for one ad account.
 * The key is checked with the network, kept encrypted, and never sent back to the browser or written to logs.
 */
api.post('/connections/:network/key', requireOwner, body('key').isString().trim().isLength({ min: 20, max: 400 }).matches(/^\S+$/), async (req, res) => {
  const { network } = req.params;
  if (!isLiveNetwork(network) || !connectsWithKey(network) || !providers[network].checkKey) return void res.status(404).json({ error: 'This network is not connected with a key.' });
  const checkKey = providers[network].checkKey!;
  if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'Paste the whole key, with no spaces.' });
  const key = String(req.body.key).trim();
  const { tenantId, name } = me(req);
  let found;
  try {
    found = await checkKey(key);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    const status = e.kind === 'temporary' ? 503 : 400;
    return void res.status(status).json({ error: e.kind === 'reconnect' ? `${networkName(network)} did not accept this key. Check that you copied all of it.` : e.message });
  }
  const connection = (await Connection.findOneAndUpdate(
    { tenantId, network, externalUserId: found.account.externalId },
    {
      login: found.login, status: 'choose_accounts', tokenExpiresAt: null, available: [found.account], warnings: [],
      sealedToken: seal(JSON.stringify({ accessToken: key }), tokenContext({ tenantId, network })), connectedAt: new Date(),
    },
    { upsert: true, returnDocument: 'after' },
  )) as ConnectionDoc;
  await logActivity(tenantId, name, `Added a ${networkName(network)} key for ${found.login}`);
  await useAccounts(connection, [found.account.externalId], name);
  res.status(201).json({ ok: true, account: found.account.name });
});

/** The owner's yes to pausing and restarting with a ChatGPT Ads key. OpenAI does not say what a key may do, so a read-only one is found out on the first change. */
api.post('/connections/openai/control', requireOwner, body('connectionId').isString().isMongoId(), body('on').isBoolean({ strict: true }), async (req, res) => {
  const { tenantId, name } = me(req);
  const on = req.body.on as boolean;
  if (on === true && !canCreateAds(me(req))) return void res.status(403).json({ error: 'Pause and restart is not open for your workspace yet.' });
  const connection = validationResult(req).isEmpty()
    ? await Connection.findOneAndUpdate({ _id: req.body.connectionId, tenantId, network: 'openai', isDemo: false }, { canControl: on }) : null;
  if (!connection) return void res.status(404).json(notFound);
  if (connection.canControl !== on) await logActivity(tenantId, name, `Turned ${on ? 'on' : 'off'} pause and restart for ${networkName('openai')} (${connection.login})`);
  res.json({ ok: true });
});

/** The owner's yes to creating and editing with a ChatGPT Ads key. Pausing comes with it: whoever can start an ad must be able to stop it. */
api.post('/connections/openai/publish', requireOwner, body('connectionId').isString().isMongoId(), body('on').isBoolean({ strict: true }), async (req, res) => {
  const { tenantId, name } = me(req);
  const on = req.body.on as boolean;
  if (on === true && !canCreateAds(me(req))) return void res.status(403).json({ error: 'Ad creation is not open for your workspace yet.' });
  const connection = validationResult(req).isEmpty()
    ? await Connection.findOneAndUpdate({ _id: req.body.connectionId, tenantId, network: 'openai', isDemo: false }, on ? { canPublish: true, canControl: true } : { canPublish: false }) : null;
  if (!connection) return void res.status(404).json(notFound);
  if (connection.canPublish !== on) await logActivity(tenantId, name, `Turned ${on ? 'on' : 'off'} ad creation and editing for ${networkName('openai')} (${connection.login})`);
  res.json({ ok: true });
});

async function findConnection(req: Request): Promise<ConnectionDoc | null> {
  if (!validationResult(req).isEmpty()) return null;
  return (await Connection.findOne({ _id: req.params.id, tenantId: me(req).tenantId, isDemo: false }).select('+sealedToken')) as ConnectionDoc | null;
}
const notFound = { error: 'That connection no longer exists.' };

api.get('/connections/:id/available', requireOwner, validId, async (req, res) => {
  const connection = await findConnection(req);
  if (!connection) return void res.status(404).json(notFound);
  if (!connection.available.length || req.query.refresh === '1') {
    try {
      const { accounts, warnings } = await providers[connection.network].listAccounts(readTokens(connection));
      connection.set({ available: accounts, warnings });
      await connection.save();
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      if (e.kind === 'reconnect') await Connection.updateOne({ _id: connection._id }, { status: 'needs_reconnect' });
      return void res.status(502).json({ error: e.message });
    }
  }
  const selected = new Set((await Account.find({ tenantId: connection.tenantId, connectionId: connection._id })).map((a) => a.externalId));
  const dto: AvailableAccountsDto = {
    connectionId: String(connection._id), network: connection.network, warnings: connection.warnings,
    accounts: connection.available.map((a) => ({
      externalId: a.externalId!, name: a.name!, currency: a.currency!, timezone: a.timezone!, health: a.health as Health,
      healthNote: a.healthNote!, managerId: a.managerId ?? null, selected: selected.has(a.externalId!),
    })),
  };
  res.json(dto);
});

api.put('/connections/:id/accounts', requireOwner, validId,
  body('externalIds').isArray({ min: 1, max: 500 }), body('externalIds.*').isString(),
  async (req, res) => {
    const connection = await findConnection(req);
    // Only accounts the network itself listed for this login are accepted, whatever the browser sends.
    const wanted = new Set<string>(Array.isArray(req.body.externalIds) ? req.body.externalIds : []);
    const chosen = connection?.available.filter((a) => wanted.has(a.externalId!)) ?? [];
    if (!connection || !chosen.length) return void res.status(400).json({ error: 'Choose at least one ad account.' });
    const { name } = me(req);
    await useAccounts(connection, chosen.map((a) => a.externalId!), name);
    res.json({ ok: true });
  });

api.delete('/connections/:id', requireOwner, validId, async (req, res) => {
  const connection = await findConnection(req);
  if (!connection) return void res.status(404).json(notFound);
  const { tenantId, name } = me(req);
  // The grant is not revoked at the network: that would also cut off other products sharing the same developer app.
  await removeConnection(tenantId, connection._id);
  await logActivity(tenantId, name, `Disconnected ${networkName(connection.network)} (${connection.login})`);
  res.json({ ok: true });
});

api.post('/sync', requireOwner, async (req, res) => {
  const accounts = await Account.find({ tenantId: me(req).tenantId }).select('_id');
  if (accounts.length) await queueSync(accounts.map((a) => a._id));
  res.status(202).json({ queued: accounts.length });
});

api.post('/demo', requireOwner, async (req, res) => {
  const { tenantId, name } = me(req);
  if (await Account.exists({ tenantId, isDemo: false })) {
    return void res.status(409).json({ error: 'Sample data is only available before a real account is connected.' });
  }
  const ids: Id[] = [];
  for (const network of LIVE_NETWORKS) {
    if (!DEMO_ACCOUNTS.some((d) => d.network === network)) continue;
    const connection = await Connection.findOneAndUpdate(
      { tenantId, network, externalUserId: 'demo' },
      { login: 'Sample data', status: 'connected', isDemo: true, connectedAt: new Date() }, { upsert: true, returnDocument: 'after' });
    for (const a of DEMO_ACCOUNTS.filter((d) => d.network === network)) {
      const account = await Account.findOneAndUpdate(
        { tenantId, network, externalId: a.externalId },
        { name: a.name, currency: 'INR', timezone: 'Asia/Kolkata', health: a.health, healthNote: a.healthNote, connectionId: connection._id, isDemo: true },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
      ids.push(account._id);
    }
  }
  await queueSync(ids);
  await logActivity(tenantId, name, 'Turned on sample data');
  res.status(201).json({ ok: true });
});

api.delete('/demo', requireOwner, async (req, res) => {
  const { tenantId, name } = me(req);
  await removeDemo(tenantId);
  await logActivity(tenantId, name, 'Cleared sample data');
  res.json({ ok: true });
});

api.get('/dashboard', query('days').isIn(['7', '14', '30']), query('currency').optional().isString().isLength({ max: 3 }),
  query('accounts').optional().isString().matches(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,199}$/), async (req: Request, res: Response) => {
  if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'That period or filter is not valid.' });
  res.json(await buildDashboard(me(req).tenantId, Number(req.query.days), req.query.currency as string | undefined, undefined,
    (req.query.accounts as string | undefined)?.split(',')));
});

api.get('/ads', query('days').isIn(['7', '14', '30']), query('currency').optional().isString().isLength({ max: 3 }),
  query('accounts').optional().isString().matches(/^[a-f0-9]{24}(,[a-f0-9]{24}){0,199}$/), async (req: Request, res: Response) => {
  if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'That period or filter is not valid.' });
  res.json(await buildAds(me(req).tenantId, Number(req.query.days), req.query.currency as string | undefined, undefined,
    (req.query.accounts as string | undefined)?.split(',')));
});

api.get('/ad-images/:id', validId, async (req: Request, res: Response) => {
  const found = validationResult(req).isEmpty() ? await Creative.findOne({ _id: req.params.id, tenantId: me(req).tenantId }).select('+image imageType') : null;
  if (!found?.image || !found.imageType) return void res.status(404).end();
  // A saved picture never changes: a new picture comes with a new creative.
  res.set({ 'Content-Type': found.imageType, 'Cache-Control': 'private, max-age=604800', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  res.send(found.image);
});

api.get('/ad-preview', query('ad').isString().matches(/^[a-f0-9]{24}:\d{1,30}$/), async (req: Request, res: Response) => {
  if (!validationResult(req).isEmpty()) return void res.status(400).json({ error: 'That ad is not valid.' });
  const [accountId, adId] = String(req.query.ad).split(':') as [string, string];
  const { tenantId } = me(req);
  const account = await Account.findOne({ _id: accountId, tenantId, isDemo: false });
  // Only an ad Puppy has read for this workspace can be previewed.
  const known = account && await AdMetric.exists({ tenantId, accountId: account._id, adId });
  const provider = account && providers[account.network];
  if (!account || !known || !provider?.previewAd) return void res.status(404).json({ error: 'No preview is available for this ad.' });
  const connection = await Connection.findOne({ _id: account.connectionId, tenantId }).select('+sealedToken');
  try {
    const preview = connection && await provider.previewAd(readTokens(connection as ConnectionDoc), adId);
    if (!preview) return void res.status(404).json({ error: 'Meta has no preview for this ad.' });
    res.set('Cache-Control', 'no-store').json(preview);
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    res.status(502).json({ error: e.message });
  }
});

api.get('/activity', async (req, res) => {
  const rows = await Activity.find({ tenantId: me(req).tenantId }).sort({ at: -1 }).limit(100);
  res.json(rows.map((r): ActivityDto => ({ id: String(r._id), at: r.at.toISOString(), actor: r.actor, text: r.text })));
});
