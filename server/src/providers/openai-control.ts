import type { ControlLevel } from '@puppy/shared';
import type { AdControl, ControlObject } from './ad-control';
import { get, getAll, post } from './openai';
import { ProviderError } from './types';

const PATH: Record<ControlLevel, string> = { campaign: 'campaigns', adset: 'ad_groups', ad: 'ads' };

/** Ids become part of the address, so anything unusual is refused. */
function safe(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new ProviderError('rejected', 'One of the ChatGPT Ads ids is not valid.');
  return id;
}
const at = (level: ControlLevel, id: string) => `/${PATH[level]}/${safe(id)}`;

const common = (r: any) => ({
  own: String(r?.status ?? '').toUpperCase(),
  dailyBudget: Number(r?.budget?.daily_spend_limit_micros) || 0, totalBudget: Number(r?.budget?.lifetime_spend_limit_micros) || 0,
  endsAt: Number(r?.end_time) > 0 ? new Date(Number(r.end_time) * 1000) : null,
});

/** OpenAI's reasons for not showing an ad. Being paused, or past its end date, is worked out from the statuses instead. */
const ISSUES: Record<string, string> = {
  ad_account_suspended: 'OpenAI has suspended this ad account.',
  ad_account_brand_review_missing_favicon: 'Your business details need a logo before ads can run.',
  ad_account_brand_review_escalated_review: 'OpenAI is still reviewing your business details.',
  ad_account_brand_review_in_progress: 'OpenAI is still reviewing your business details.',
  ad_account_brand_review_rejected: 'OpenAI rejected your business details.',
  ad_account_payment_method_missing_or_unauthorized: 'The ad account has no working payment method.',
  ad_account_threshold_payment_failed: 'A payment for this ad account failed.',
  ad_account_persona_verification_not_approved: 'OpenAI has not approved the identity check for this ad account.',
  ad_account_persona_verification_step_up_required: 'OpenAI needs another identity check for this ad account.',
  ad_account_budget_exhausted: 'The ad account has reached its spending limit.',
  campaign_budget_exhausted: 'The campaign has used up its budget.',
  campaign_not_started: 'The campaign’s start date has not come yet.',
  campaign_has_no_ad_groups: 'The campaign has no ad groups.',
  campaign_has_no_serving_ready_ad_groups: 'None of its ad groups is ready to run.',
  ad_group_has_no_ads: 'The ad group has no ads.',
  review_not_approved: 'OpenAI has not approved the ad.',
  ad_in_review: 'OpenAI is still reviewing the ad.',
  landing_page_crawl_issue: 'OpenAI could not open the ad’s web page.',
  partial_serving_review_not_approved: 'OpenAI has not approved some of its ads.',
  partial_serving_ad_in_review: 'OpenAI is still reviewing some of its ads.',
  partial_serving_landing_page_crawl_issue: 'OpenAI could not open the web page of some of its ads.',
};
const issuesOf = (r: any): string[] => [...new Set((Array.isArray(r?.serving_issues) ? r.serving_issues : []).map((i: any) => ISSUES[String(i?.code)]).filter(Boolean))] as string[];

/** The reasons are extra. If OpenAI refuses to add them, the switch itself must still be readable, or nothing could be paused. */
export async function one(token: string, level: ControlLevel, id: string): Promise<any> {
  try {
    return await get(at(level, id), [['include[]', 'serving_issues']], token);
  } catch (e) {
    if (!(e instanceof ProviderError) || e.kind !== 'rejected') throw e;
    return get(at(level, id), [], token);
  }
}

function effectiveOf(own: string, above: ControlObject['above'], review: string): string {
  if (own !== 'ACTIVE') return own;
  const off = above.filter((a) => a.own !== 'ACTIVE').at(-1);
  if (off) return `${off.level === 'campaign' ? 'CAMPAIGN' : 'AD_GROUP'}_${off.own || 'PAUSED'}`;
  return review === 'in_review' || review === 'rejected' ? review.toUpperCase() : own;
}

export const openaiControl: AdControl = {
  name: 'ChatGPT Ads', group: 'ad group', manager: 'ChatGPT Ads Manager', unit: () => 1e6, cascades: false,

  // OpenAI does not say which ad group or campaign something is in, so what Puppy read earlier is used.
  async read(token, level, id, { adsetId, campaignId }) {
    const levels: [ControlLevel, string][] = level === 'ad' ? [['adset', adsetId], ['campaign', campaignId]] : level === 'adset' ? [['campaign', campaignId]] : [];
    const [r, ...parents] = await Promise.all([one(token, level, id), ...levels.filter(([, p]) => p).map(async ([l, p]) => ({ level: l, r: await get(at(l, p), [], token) }))]);
    const above = parents.map((p) => ({ level: p.level, name: String(p.r.name ?? ''), ...common(p.r) }));
    const mine = common(r);
    return {
      ...mine, name: String(r.name ?? ''), account: null, above, issues: issuesOf(r),
      effective: effectiveOf(mine.own, above, String(r.review_status ?? r.review?.status ?? '')),
      // OpenAI wants the owner to confirm something first. Puppy must not confirm it unseen.
      ...(r.review_resume_confirmation?.system_paused ? { blocked: 'OpenAI paused this campaign itself and wants you to confirm before it runs again. Do that in ChatGPT Ads Manager.' } : {}),
    };
  },

  async children(token, id, edge) {
    const [level, by] = edge === 'adsets' ? (['adset', 'campaign_id'] as const) : (['ad', 'ad_group_id'] as const);
    return (await getAll(`/${PATH[level]}`, [[by, safe(id)], ['limit', '500']], token)).map((r) => { const c = common(r); return { id: String(r.id), effective: c.own, ...c }; });
  },

  async setStatus(token, level, id, status) {
    let now: any;
    try {
      now = await post(`${at(level, id)}/${status === 'ACTIVE' ? 'activate' : 'pause'}`, token);
    } catch (e) {
      if (!(e instanceof ProviderError) || e.kind !== 'temporary') throw e;
      // Setting the same status twice does no harm.
      throw new ProviderError('temporary', 'ChatGPT Ads did not confirm this change, so it may or may not have happened. Wait a minute and open this again to see its current state.');
    }
    if (now?.status && String(now.status).toUpperCase() !== status) throw new ProviderError('rejected', 'ChatGPT Ads did not make this change.');
  },
};
