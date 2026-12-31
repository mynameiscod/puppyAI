import type { ControlLevel } from '@puppy/shared';
import { get, getAll, post } from './meta';
import type { AdControl } from './ad-control';
import { form, num, refuse, WHOLE_UNITS } from './meta-publish';
import { ProviderError } from './types';

const BUDGET = 'daily_budget,lifetime_budget';
const FIELDS: Record<ControlLevel, string> = {
  campaign: `name,account_id,status,effective_status,${BUDGET},stop_time`,
  adset: `name,account_id,status,effective_status,${BUDGET},end_time,campaign{name,status,${BUDGET},stop_time}`,
  ad: `name,account_id,status,effective_status,adset{name,status,${BUDGET},end_time},campaign{name,status,${BUDGET},stop_time}`,
};
const common = (r: any) => {
  const end = Date.parse(r?.end_time ?? r?.stop_time ?? '');
  return {
    own: String(r?.status ?? ''), dailyBudget: Number(r?.daily_budget) || 0, totalBudget: Number(r?.lifetime_budget) || 0,
    // Meta writes "no end" as 1970.
    endsAt: end > 0 ? new Date(end) : null,
  };
};

/** The only code in Puppy that can start or stop spending at Meta. */
export const metaControl: AdControl = {
  name: 'Meta', group: 'ad set', manager: 'Meta Ads Manager', unit: (currency) => (WHOLE_UNITS.has(currency) ? 1 : 100), cascades: true,

  async read(token, level, id) {
    const r = await get(`/${num(id)}`, { fields: FIELDS[level] }, token, refuse);
    return {
      ...common(r), name: String(r.name ?? ''), account: String(r.account_id ?? ''), effective: String(r.effective_status ?? ''),
      above: (['adset', 'campaign'] as const).filter((l) => r[l]).map((l) => ({ level: l, name: String(r[l].name ?? ''), ...common(r[l]) })),
    };
  },

  async children(token, id, edge) {
    const fields = `id,status,effective_status${edge === 'adsets' ? `,${BUDGET},end_time` : ''}`;
    return (await getAll(`/${num(id)}/${edge}`, { fields, limit: '200' }, token, refuse))
      .map((r) => ({ id: String(r.id), effective: String(r.effective_status ?? ''), ...common(r) }));
  },

  async setStatus(token, _level, id, status) {
    try {
      const { success } = await post(`/${num(id)}`, form({ status }), token, refuse);
      if (success === false) throw new ProviderError('rejected', 'Meta did not make this change.');
    } catch (e) {
      if (!(e instanceof ProviderError) || e.kind !== 'temporary') throw e;
      // Unlike creating an ad, setting the same status twice does no harm.
      throw new ProviderError('temporary', 'Meta did not confirm this change, so it may or may not have happened. Wait a minute and open this again to see its current state.');
    }
  },
};
