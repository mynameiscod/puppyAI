import type { Health, LiveNetwork } from '@puppy/shared';
import type { AdDailyRow, AdsData, CreativeInfo, DailyRow } from '../providers';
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

interface DemoAd { adset: string; name: string; kind: 'image' | 'video' | 'text'; title: string; body: string; spend: number; results: number }
const META_ADS: DemoAd[] = [
  { adset: 'Students 18 to 24, Hyderabad', name: 'Video: a student\'s first job', kind: 'video', title: 'From fresher to developer in 6 months', body: 'Hear how Ravi got placed after our full stack course.', spend: 0.34, results: 0.42 },
  { adset: 'Students 18 to 24, Hyderabad', name: 'Image: placement numbers', kind: 'image', title: '1,200 students placed last year', body: 'Book a free demo class this weekend.', spend: 0.22, results: 0.12 },
  { adset: 'Lookalike: past students', name: 'Image: weekend batch', kind: 'image', title: 'New weekend batch starts Monday', body: 'Learn while you work. Limited seats.', spend: 0.27, results: 0.3 },
  { adset: 'Lookalike: past students', name: 'Video: demo class clip', kind: 'video', title: 'Watch 2 minutes of a real class', body: 'See how our trainers teach before you join.', spend: 0.17, results: 0.16 },
];
const GOOGLE_ADS: DemoAd[] = [
  { adset: 'Course keywords', name: 'Search ad A', kind: 'text', title: 'Full Stack Course | Placement Support | Free Demo Class', body: 'Live classes with projects. Join 1,200 placed students.', spend: 0.38, results: 0.44 },
  { adset: 'Course keywords', name: 'Search ad B', kind: 'text', title: 'Learn Java in Hyderabad | Weekend Batches', body: 'Classroom and online. Talk to a counsellor today.', spend: 0.24, results: 0.2 },
  { adset: 'Location keywords', name: 'Search ad C', kind: 'text', title: 'Training Institute Near You | Madhapur', body: 'Walk in for a free career session.', spend: 0.38, results: 0.36 },
];
const COLOURS = [['#0d4f43', '#f5b13d'], ['#1f3a8a', '#38bdf8'], ['#7c2d12', '#fb923c'], ['#4c1d95', '#f472b6']];
const xml = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A made-up ad picture, drawn here, so sample data needs nothing from outside. */
function picture(ad: DemoAd, n: number): string {
  const [a, b] = COLOURS[n % COLOURS.length]!;
  const lines: string[] = [];
  for (const word of ad.title.split(' ')) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= 16) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const text = lines.map((l, i) => `<text x="36" y="${130 + i * 50}" font-size="42" font-weight="700" fill="#fff">${xml(l)}</text>`).join('');
  const play = ad.kind === 'video' ? '<circle cx="240" cy="350" r="38" fill="#fff" opacity=".9"/><path d="M228 330v40l32-20z" fill="#15231f"/>' : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 480" font-family="system-ui,sans-serif"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="480" height="480" fill="url(#g)"/><rect x="36" y="414" width="104" height="34" rx="17" fill="#fff" opacity=".9"/><text x="88" y="437" font-size="17" font-weight="700" text-anchor="middle" fill="#15231f">SAMPLE</text>${text}${play}</svg>`;
}

/** Splits whole numbers so the parts always add up to the campaign exactly. */
function split(total: number, weights: number[], step = 1): number[] {
  const sum = weights.reduce((x, y) => x + y, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum / step) * step);
  parts[parts.length - 1]! += total - parts.reduce((x, y) => x + y, 0);
  return parts;
}

export type DemoCreative = CreativeInfo & { svg?: string };
export function demoAds(externalId: string, from: string, to: string, yesterday: string): AdsData & { creatives: DemoCreative[] } {
  const account = DEMO_ACCOUNTS.find((a) => a.externalId === externalId);
  if (!account) return { rows: [], creatives: [] };
  const templates = account.network === 'meta' ? META_ADS : GOOGLE_ADS;
  const creatives: DemoCreative[] = [];
  const ads = account.campaigns.flatMap((c, ci) => templates.map((t, ti) => {
    const adId = `${c.id}-ad${ti + 1}`;
    const creative: DemoCreative = { creativeId: `${adId}-creative`, kind: t.kind, title: t.title, body: t.body, cta: t.kind === 'text' ? '' : 'LEARN_MORE', imageUrl: null };
    if (t.kind !== 'text') creative.svg = picture(t, ci + ti);
    creatives.push(creative);
    return { ...t, campaign: c, adId, adsetId: `${c.id}-set${[...new Set(templates.map((x) => x.adset))].indexOf(t.adset) + 1}`, creativeId: creative.creativeId };
  }));
  const rows: AdDailyRow[] = demoRows(externalId, from, to, yesterday).flatMap((r) => {
    const mine = ads.filter((a) => a.campaign.id === r.campaignId);
    const shares = mine.map((a) => a.spend * (0.85 + noise(`${r.date}${a.adId}`) * 0.3));
    const spend = split(r.spendMicros, shares, 10_000);
    const views = split(r.impressions, shares);
    const clicks = split(r.clicks, shares);
    const results = split(r.results, mine.map((a, i) => a.results * (0.8 + noise(`${a.adId}${r.date}`) * 0.4) + i * 1e-9));
    return mine.map((a, i) => ({
      campaignId: r.campaignId, campaignName: r.campaignName, adsetId: a.adsetId, adsetName: a.adset, adsetStatus: 'ACTIVE',
      adId: a.adId, adName: a.name, adStatus: 'ACTIVE', creativeId: a.creativeId, date: r.date,
      spendMicros: spend[i]!, impressions: views[i]!, clicks: clicks[i]!, results: results[i]!,
    }));
  });
  return { rows, creatives };
}
