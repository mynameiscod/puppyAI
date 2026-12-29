import type { ControlLevel } from '@puppy/shared';
import { get, getAll, post } from './meta';
import { form, num, refuse } from './meta-publish';
import { ProviderError } from './types';

/** One campaign, ad set or ad as Meta has it now. Budgets are in the unit Meta counts in, such as paise. */
export interface MetaObject {
  name: string; account: string;
  /** Its own switch. `effective` also takes in the ad set and campaign above it, and Meta's review. */
  own: string; effective: string;
  dailyBudget: number; totalBudget: number; endsAt: Date | null;
  /** Nearest first: an ad's ad set, then its campaign. */
  above: { level: ControlLevel; name: string; own: string; dailyBudget: number; totalBudget: number; endsAt: Date | null }[];
}
export interface ChildStatus { id: string; own: string; effective: string; dailyBudget: number; totalBudget: number; endsAt: Date | null }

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

/** The only code in Puppy that can start or stop spending at Meta. Every call follows an owner's click on one named thing. */
export const metaControl = {
  async read(token: string, level: ControlLevel, id: string): Promise<MetaObject> {
    const r = await get(`/${num(id)}`, { fields: FIELDS[level] }, token, refuse);
    return {
      ...common(r), name: String(r.name ?? ''), account: String(r.account_id ?? ''), effective: String(r.effective_status ?? ''),
      above: (['adset', 'campaign'] as const).filter((l) => r[l]).map((l) => ({ level: l, name: String(r[l].name ?? ''), ...common(r[l]) })),
    };
  },

  async children(token: string, id: string, edge: 'adsets' | 'ads'): Promise<ChildStatus[]> {
    const fields = `id,status,effective_status${edge === 'adsets' ? `,${BUDGET},end_time` : ''}`;
    return (await getAll(`/${num(id)}/${edge}`, { fields, limit: '200' }, token, refuse))
      .map((r) => ({ id: String(r.id), effective: String(r.effective_status ?? ''), ...common(r) }));
  },

  async setStatus(token: string, id: string, status: 'ACTIVE' | 'PAUSED'): Promise<void> {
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
