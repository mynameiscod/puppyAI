import type { Health, LiveNetwork } from '@puppy/shared';
import type { DailyRow } from '../providers';
import { eachDay } from './dates';

interface DemoCampaign { id: string; name: string; perDay: number; cpm: number; ctr: number; rate: number }
interface DemoAccount { network: LiveNetwork; externalId: string; name: string; health: Health; healthNote: string; campaigns: DemoCampaign[]; story?: 'stopped' | 'overspend' }

/** Invented figures for an invented business. Flagged isDemo everywhere and never mixed with real accounts. */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  { network: 'meta', externalId: 'demo-meta-1', name: 'Sample Academy: Admissions', health: 'active', healthNote: 'Active', campaigns: [
    { id: 'm1', name: 'Full stack course, Hyderabad', perDay: 2100, cpm: 118, ctr: 0.016, rate: 0.085 },
    { id: 'm2', name: 'Data engineering, Telugu video', perDay: 1650, cpm: 96, ctr: 0.021, rate: 0.072 },
    { id: 'm3', name: 'Demo class, WhatsApp', perDay: 900, cpm: 104, ctr: 0.019, rate: 0.11 },
  ] },
  { network: 'meta', externalId: 'demo-meta-2', name: 'Sample Academy: Bengaluru', health: 'active', healthNote: 'Active', story: 'stopped', campaigns: [
    { id: 'm4', name: 'Weekend batch, working professionals', perDay: 1100, cpm: 142, ctr: 0.013, rate: 0.061 },
  ] },
  { network: 'google', externalId: 'demo-google-1', name: 'Sample Academy: Search', health: 'active', healthNote: 'Active', story: 'overspend', campaigns: [
    { id: 'g1', name: 'Course search, brand', perDay: 780, cpm: 720, ctr: 0.092, rate: 0.14 },
    { id: 'g2', name: 'Java training near me', perDay: 1900, cpm: 910, ctr: 0.054, rate: 0.083 },
    { id: 'g3', name: 'YouTube, student stories', perDay: 640, cpm: 88, ctr: 0.006, rate: 0.03 },
  ] },
];

function noise(seed: string): number {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function demoRows(externalId: string, from: string, to: string, yesterday: string): DailyRow[] {
  const account = DEMO_ACCOUNTS.find((a) => a.externalId === externalId);
  if (!account) return [];
  return account.campaigns.flatMap((c) => eachDay(from, to).flatMap((date): DailyRow[] => {
    if (account.story === 'stopped' && date >= yesterday) return [];
    const weekend = [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) ? 0.78 : 1;
    const age = (Date.parse(yesterday) - Date.parse(date)) / 864e5;
    const spike = account.story === 'overspend' && date === yesterday ? 2.1 : 1;
    const spend = c.perDay * weekend * (1.12 - age * 0.003) * (0.86 + noise(c.id + date) * 0.28) * spike;
    const impressions = Math.round((spend / c.cpm) * 1000);
    const clicks = Math.round(impressions * c.ctr * (0.9 + noise(`${date}k${c.id}`) * 0.2));
    return [{
      campaignId: c.id, campaignName: c.name, campaignStatus: 'ACTIVE', date, spendMicros: Math.round(spend * 100) * 10_000,
      impressions, clicks, results: Math.round(clicks * c.rate * (0.8 + noise(`${date}r${c.id}`) * 0.4)),
    }];
  }));
}
