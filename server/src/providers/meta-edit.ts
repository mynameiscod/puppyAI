import type { ControlLevel } from '@puppy/shared';
import { get, post } from './meta';
import { form, num, refuse } from './meta-publish';
import { ProviderError } from './types';

const FIELDS: Record<ControlLevel, string> = {
  campaign: 'name,account_id,status,daily_budget,lifetime_budget',
  adset: 'name,account_id,status,daily_budget,lifetime_budget,end_time,targeting',
  ad: 'name,account_id,status,creative{id,object_story_spec,asset_feed_spec,product_set_id,url_tags,degrees_of_freedom_spec,contextual_multi_ads}',
};
const unsure = (e: unknown): never => {
  if (!(e instanceof ProviderError) || e.kind !== 'temporary') throw e;
  throw new ProviderError('temporary', 'Meta did not confirm this change, so it may or may not have been saved. Wait a minute and open this again to see how it is now.');
};

/** Changing what already exists at Meta. Every call follows an owner's click on Save. None of it can start or stop an ad. */
export const metaEditing = {
  read: (token: string, level: ControlLevel, id: string): Promise<any> => get(`/${num(id)}`, { fields: FIELDS[level] }, token, refuse),

  /** A copy of an ad's creative with a new story. Its other settings, such as link tags, stay the same. */
  async newVersion(token: string, act: string, old: any, name: string, story: object): Promise<string> {
    // Meta still answers with this old bundle of settings, but no longer takes it.
    const { standard_enhancements: _, ...features } = old.degrees_of_freedom_spec?.creative_features_spec ?? {};
    const { id } = await post(`/act_${num(act)}/adcreatives`, form({
      name: name.slice(0, 100), object_story_spec: story, url_tags: old.url_tags || undefined, contextual_multi_ads: old.contextual_multi_ads,
      ...(Object.keys(features).length && { degrees_of_freedom_spec: { ...old.degrees_of_freedom_spec, creative_features_spec: features } }),
    }), token, refuse).catch(unsure);
    if (!id) throw new ProviderError('rejected', 'Meta did not save the new version, so the ad is as it was.');
    return num(String(id));
  },

  async update(token: string, id: string, fields: Record<string, string | number | object>): Promise<void> {
    const { success } = await post(`/${num(id)}`, form(fields), token, refuse).catch(unsure);
    if (success === false) throw new ProviderError('rejected', 'Meta did not make this change.');
  },
};
