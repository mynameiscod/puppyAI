import { LIVE_NETWORKS, type AdKind, type AdRow, type AdsDto, type AdsetRow, type LiveNetwork } from '@puppy/shared';
import { AdMetric, Connection, Creative, Metric, type Id } from '../models';
import { addDays, todayIn } from './dates';
import { isRunning, money, pickAccounts, ratio, RESULT_LABEL } from './dashboard';

const GROUP_LABEL: Record<LiveNetwork, string> = { meta: 'Ad sets', google: 'Ad groups', openai: 'Ad groups' };

interface Sum { spend: number; impressions: number; clicks: number; results: number }
const numbers = (s: Sum) => ({
  spend: money(s.spend), impressions: s.impressions, clicks: s.clicks, ctr: ratio(s.clicks, s.impressions),
  cpc: ratio(money(s.spend), s.clicks), results: s.results, costPerResult: ratio(money(s.spend), s.results),
});

export async function buildAds(tenantId: Id, days: number, wantedCurrency?: string, now = new Date(), only: string[] = []): Promise<AdsDto> {
  const { tenant, allAccounts, currencies, currency, inCurrency, picked, accounts } = await pickAccounts(tenantId, wantedCurrency, only);
  const to = addDays(todayIn(tenant?.timezone ?? 'Asia/Kolkata', now), -1);
  const from = addDays(to, 1 - days);
  const byId = new Map(accounts.map((a) => [String(a._id), a]));

  type Group = { _id: { a: Id; ad: string } } & Sum & {
    campaignId: string; campaignName: string; adsetId: string; adsetName: string; adsetStatus: string; adName: string; adStatus: string; creativeId: string;
  };
  const rows = await AdMetric.aggregate<Group>([
    { $match: { tenantId, accountId: { $in: accounts.map((a) => a._id) }, date: { $gte: from, $lte: to } } },
    // Names and statuses come from the latest day, so a renamed ad shows its new name.
    { $sort: { date: 1 } },
    { $group: {
      _id: { a: '$accountId', ad: '$adId' },
      campaignId: { $last: '$campaignId' }, campaignName: { $last: '$campaignName' },
      adsetId: { $last: '$adsetId' }, adsetName: { $last: '$adsetName' }, adsetStatus: { $last: '$adsetStatus' },
      adName: { $last: '$adName' }, adStatus: { $last: '$adStatus' }, creativeId: { $last: '$creativeId' },
      spend: { $sum: '$spendMicros' }, impressions: { $sum: '$impressions' }, clicks: { $sum: '$clicks' }, results: { $sum: '$results' },
    } },
  ]);

  const changeable = accounts.filter((a) => (a.network === 'meta' || a.network === 'openai') && !a.isDemo);
  const connections = await Connection.find({ tenantId, _id: { $in: changeable.map((a) => a.connectionId) }, $or: [{ canPublish: true }, { network: 'openai', canControl: true }], status: { $ne: 'needs_reconnect' } }).select('network canPublish canControl');
  const logins = new Set(connections.filter((c) => c.network === 'meta' || c.canControl).map((c) => String(c._id)));
  const editors = new Set(connections.filter((c) => c.network === 'openai' && c.canPublish).map((c) => String(c._id)));
  const canControl = (a: { isDemo: boolean; connectionId: Id }) => !a.isDemo && logins.has(String(a.connectionId));
  const canEdit = (a: { isDemo: boolean; connectionId: Id }) => !a.isDemo && editors.has(String(a.connectionId));
  const campaignRows = await Metric.aggregate<{ _id: { a: Id; c: string }; name: string; status: string }>([
    { $match: { tenantId, accountId: { $in: accounts.map((a) => a._id) }, date: { $gte: from } } },
    { $sort: { date: 1 } },
    { $group: { _id: { a: '$accountId', c: '$campaignId' }, name: { $last: '$campaignName' }, status: { $last: '$campaignStatus' } } },
  ]);

  const campaignStatus = new Map(campaignRows.map((c) => [`${c._id.a}:${c._id.c}`, c.status]));
  /** ChatGPT Ads gives each thing only its own switch, so what is above it is added here, in the way Meta does it. */
  const withAbove = (network: string, own: string, campaignKey: string, adsetStatus = '') => {
    if (network !== 'openai' || !isRunning(own)) return own;
    const campaign = campaignStatus.get(campaignKey);
    if (campaign && !isRunning(campaign)) return `CAMPAIGN_${campaign.toUpperCase()}`;
    return adsetStatus && !isRunning(adsetStatus) ? `AD_GROUP_${adsetStatus.toUpperCase()}` : own;
  };

  const creatives = await Creative.find({ tenantId, accountId: { $in: accounts.map((a) => a._id) }, creativeId: { $in: [...new Set(rows.map((r) => r.creativeId).filter(Boolean))] } });
  const look = new Map(creatives.map((c) => [`${c.accountId}:${c.creativeId}`, c]));

  const pairs = rows.map((r) => {
    const account = byId.get(String(r._id.a))!;
    const c = look.get(`${r._id.a}:${r.creativeId}`);
    const adStatus = withAbove(account.network, r.adStatus, `${r._id.a}:${r.campaignId}`, r.adsetStatus);
    const ad: AdRow = {
      key: `${r._id.a}:${r._id.ad}`, network: account.network, account: account.name,
      campaignKey: `${r._id.a}:${r.campaignId}`, campaign: r.campaignName || 'Unnamed campaign',
      adsetKey: `${r._id.a}:${r.adsetId}`, adset: r.adsetName || (account.network === 'meta' ? 'Unnamed ad set' : 'Unnamed ad group'),
      name: r.adName || 'Unnamed ad', status: adStatus,
      // Meta's status already includes the ad set and campaign. Google's does not.
      running: isRunning(adStatus) && (account.network === 'meta' || isRunning(r.adsetStatus)),
      kind: (c?.kind as AdKind | undefined) ?? null, image: c?.imageType ? `/api/ad-images/${c._id}` : null,
      title: c?.title ?? '', body: c?.body ?? '', cta: c?.cta ?? '',
      canPreview: account.network === 'meta' && !account.isDemo, canControl: canControl(account), canEdit: canEdit(account),
      ...numbers(r),
    };
    return { r, ad };
  }).sort((x, y) => y.r.spend - x.r.spend);
  const ads = pairs.map((p) => p.ad);

  const sets = new Map<string, { first: (typeof pairs)[number]; sum: Sum; ads: number; images: string[] }>();
  for (const p of pairs) {
    const entry = sets.get(p.ad.adsetKey) ?? { first: p, sum: { spend: 0, impressions: 0, clicks: 0, results: 0 }, ads: 0, images: [] };
    entry.ads++;
    for (const k of ['spend', 'impressions', 'clicks', 'results'] as const) entry.sum[k] += p.r[k];
    if (p.ad.image && entry.images.length < 3) entry.images.push(p.ad.image);
    sets.set(p.ad.adsetKey, entry);
  }
  const adsets: AdsetRow[] = [...sets.values()].map(({ first: { r, ad }, sum, ads: count, images }) => ({ ad, sum, count, images, status: withAbove(ad.network, r.adsetStatus, ad.campaignKey) })).map(({ ad, sum, count, images, status }) => ({
    key: ad.adsetKey, network: ad.network, account: ad.account, campaignKey: ad.campaignKey, campaign: ad.campaign,
    name: ad.adset, status, running: isRunning(status), ads: count, images, canControl: ad.canControl, canEdit: ad.canEdit, ...numbers(sum),
  })).sort((a, b) => b.spend - a.spend);

  const networks = LIVE_NETWORKS.filter((n) => accounts.some((a) => a.network === n)).map((network) => {
    const sum: Sum = { spend: 0, impressions: 0, clicks: 0, results: 0 };
    for (const p of pairs) if (p.ad.network === network) for (const k of ['spend', 'impressions', 'clicks', 'results'] as const) sum[k] += p.r[k];
    const n = numbers(sum);
    return { network, groupLabel: GROUP_LABEL[network], resultsLabel: RESULT_LABEL[network], spend: n.spend, results: n.results, costPerResult: n.costPerResult };
  });

  return {
    mode: !allAccounts.length ? 'empty' : allAccounts.some((a) => a.isDemo) ? 'demo' : 'live',
    range: { days, from, to }, currency, currencies,
    choices: inCurrency.map((a) => ({ id: String(a._id), name: a.name, network: a.network })), selected: picked.map((a) => String(a._id)),
    networks, adsets, ads,
    campaigns: campaignRows.map((c) => ({ key: `${c._id.a}:${c._id.c}`, name: c.name || 'Unnamed campaign', status: c.status, canControl: canControl(byId.get(String(c._id.a))!), canEdit: canEdit(byId.get(String(c._id.a))!) })),
    readOnly: LIVE_NETWORKS.filter((n) => changeable.some((a) => a.network === n && !logins.has(String(a.connectionId)))),
    problems: accounts.filter((a) => a.adsError).map((a) => ({ account: a.name, message: a.adsError! })),
    syncing: allAccounts.some((a) => a.syncState === 'queued' || a.syncState === 'syncing'),
  };
}
