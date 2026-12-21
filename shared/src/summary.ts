import type { CompetitorAdDto } from './types';

/** An ad that has run this long is treated as one that brings leads: advertisers stop ads that do not. */
export const WINNER_DAYS = 30;
export const PROVEN_DAYS = 90;
/** Below this many winners, the comparison says too little to show. */
export const MIN_WINNERS = 5;

export interface ShareRow { key: string; label: string; winners: number; rest: number; winnerCount: number; restCount: number }
export interface ShareGroup { id: string; title: string; rows: ShareRow[] }
export interface Finding { text: string; more: boolean; label: string; winners: number; rest: number }
export interface ScoredAd { ad: CompetitorAdDto; score: number; reasons: string[] }
export interface AdvertiserRow { name: string; winners: number; proven: number; total: number }
export interface CompetitorSummary {
  total: number; winners: number; proven: number; rest: number; enough: boolean;
  groups: ShareGroup[]; findings: Finding[]; top: ScoredAd[]; advertisers: AdvertiserRow[];
  words: { winners: number | null; rest: number | null };
}

export const FORMAT_LABEL: Record<CompetitorAdDto['format'], string> = { video: 'Video', image: 'Picture', carousel: 'Carousel', text: 'Text only' };
export const LANGUAGE_LABEL: Record<CompetitorAdDto['language'], string> = { en: 'English', te: 'Telugu', hi: 'Hindi', other: 'Other' };

/** Promises that course ads make, found in English, Telugu or Hindi text. */
export const OFFERS: [string, RegExp][] = [
  ['Free demo or class', /free\s*(demo|class|session|webinar|workshop|master\s?class|counsel)|demo class|ఉచిత|ఫ్రీ|मुफ्त|फ्री/i],
  ['Placement help', /placement|placed|hiring partner|job (assistance|support)|ప్లేస్‌మెంట్|ప్లేస్మెంట్|प्लेसमेंट/i],
  ['Job guarantee', /job guarantee|guaranteed job|100\s?% job|assured job|job assured|job ready/i],
  ['Salary or package', /salary|\blpa\b|\bctc\b|package|per annum|జీతం|सैलरी/i],
  ['Certificate', /certif|సర్టిఫికేట్|सर्टिफिकेट/i],
  ['Internship', /internship|ఇంటర్న్‌షిప్/i],
  ['Real projects', /real[\s-]?(time|world|life)\s+projects?|live projects?|hands[\s-]on|capstone/i],
  ['Weekend batch', /weekend|saturday|sunday/i],
  ['Online or live classes', /online|live (class|session|training)|zoom/i],
  ['Fees, discount or EMI', /\bfees?\b|discount|\bemi\b|scholarship|% off|₹|rs\.?\s?\d/i],
  ['Limited seats or deadline', /limited seats|few seats|seats? (left|filling)|last date|hurry|ending soon|closes|only \d+ seats/i],
  ['New batch starting', /new batch|batch starts?|admissions? (open|start)|starting (on|from)|enroll now|register now/i],
  ['Freshers or non-IT', /fresher|non[\s-]?it|career gap|any (degree|graduate)|career switch/i],
  ['AI in the course', /\bai\b|artificial intelligence|gen\s?ai|generative|chatgpt|llm/i],
  ['Phone or WhatsApp', /whatsapp|call (us|now)|\+91|\b[6-9]\d{9}\b/i],
];

const words = (a: CompetitorAdDto) => `${a.title} ${a.body}`.trim().split(/\s+/).filter(Boolean).length;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const PLACE: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', messenger: 'Messenger', audience_network: 'Audience Network', threads: 'Threads' };

/** 0 to 100, from how long the ad ran, how many versions run, whether it still runs, and where. */
export function scoreAd(a: CompetitorAdDto): ScoredAd {
  const days = a.daysRunning ?? 0;
  const score = Math.round(Math.min(days, 180) / 180 * 55 + (Math.min(a.versions, 10) - 1) / 9 * 20 + (a.active ? 15 : 0) + (a.platforms.length >= 2 ? 10 : 0));
  const reasons = [
    days ? `Running ${days} days` : '',
    a.versions > 1 ? `${a.versions} versions` : '',
    a.active ? 'Still running' : '',
    a.platforms.length >= 2 ? `On ${a.platforms.map((p) => PLACE[p] ?? p).join(', ')}` : '',
  ].filter(Boolean);
  return { ad: a, score, reasons };
}

function shares(winners: CompetitorAdDto[], rest: CompetitorAdDto[], items: [string, string, (a: CompetitorAdDto) => boolean][]): ShareRow[] {
  return items.map(([key, label, has]) => {
    const winnerCount = winners.filter(has).length;
    const restCount = rest.filter(has).length;
    return { key, label, winnerCount, restCount, winners: winners.length ? winnerCount / winners.length : 0, rest: rest.length ? restCount / rest.length : 0 };
  }).filter((r) => r.winnerCount + r.restCount > 0);
}

const WHAT: Record<string, (label: string) => string> = {
  format: (l) => `are ${l.toLowerCase()} ads`,
  language: (l) => `are in ${l}`,
  offer: (l) => `promise "${l}"`,
  cta: (l) => `use the "${l}" button`,
  city: (l) => `name ${l}`,
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * What competitors' long-running ads have in common, against the ads that ran less than 30 days.
 * Meant for one network at a time: Meta and Google ads are never mixed.
 */
export function summarize(ads: CompetitorAdDto[]): CompetitorSummary {
  const dated = ads.filter((a) => a.daysRunning !== null);
  const winners = dated.filter((a) => a.daysRunning! >= WINNER_DAYS);
  const rest = dated.filter((a) => a.daysRunning! < WINNER_DAYS);
  const text = (a: CompetitorAdDto) => `${a.title} ${a.body}`;

  const ctas = [...new Set(dated.map((a) => a.cta).filter(Boolean))];
  const cities = [...new Set(dated.flatMap((a) => a.cities))];
  const groups: ShareGroup[] = [
    { id: 'format', title: 'Format', rows: shares(winners, rest, (Object.keys(FORMAT_LABEL) as CompetitorAdDto['format'][]).map((f) => [f, FORMAT_LABEL[f], (a) => a.format === f])) },
    { id: 'language', title: 'Language', rows: shares(winners, rest, (Object.keys(LANGUAGE_LABEL) as CompetitorAdDto['language'][]).map((l) => [l, LANGUAGE_LABEL[l], (a) => a.language === l])) },
    { id: 'offer', title: 'What the ad promises', rows: shares(winners, rest, OFFERS.map(([label, re]) => [label, label, (a) => re.test(text(a))])) },
    { id: 'cta', title: 'Button', rows: shares(winners, rest, ctas.map((c) => [c, c, (a) => a.cta === c])) },
    { id: 'city', title: 'City named in the ad', rows: shares(winners, rest, cities.map((c) => [c, c, (a) => a.cities.includes(c)])) },
  ].map((g) => ({ ...g, rows: g.rows.sort((a, b) => b.winners - a.winners || b.rest - a.rest).slice(0, g.id === 'offer' ? 15 : 8) }));

  const enough = winners.length >= MIN_WINNERS && rest.length >= MIN_WINNERS;
  // Differences of 15 points or more, seen in at least 3 winners, are worth saying out loud.
  const findings: Finding[] = enough ? groups.flatMap((g) => g.rows.map((r) => ({ ...r, group: g.id })))
    .filter((r) => Math.abs(r.winners - r.rest) >= 0.15 && (r.winnerCount >= 3 || r.restCount >= 3))
    .sort((a, b) => Math.abs(b.winners - b.rest) - Math.abs(a.winners - a.rest))
    .slice(0, 8)
    .map((r) => {
      const more = r.winners > r.rest;
      const what = WHAT[r.group]?.(r.label) ?? `use "${r.label}"`;
      return { label: r.label, winners: r.winners, rest: r.rest, more, text: `${more ? 'More' : 'Fewer'} winners ${what}: ${pct(r.winners)} of winners against ${pct(r.rest)} of the rest.` };
    }) : [];

  const byName = new Map<string, AdvertiserRow>();
  for (const a of dated) {
    const row = byName.get(a.advertiser) ?? { name: a.advertiser || 'Unknown', winners: 0, proven: 0, total: 0 };
    row.total++;
    if (a.daysRunning! >= WINNER_DAYS) row.winners++;
    if (a.daysRunning! >= PROVEN_DAYS) row.proven++;
    byName.set(a.advertiser, row);
  }

  return {
    total: dated.length, winners: winners.length, rest: rest.length, enough,
    proven: winners.filter((a) => a.daysRunning! >= PROVEN_DAYS).length,
    groups, findings,
    top: winners.map(scoreAd).sort((a, b) => b.score - a.score || (b.ad.daysRunning ?? 0) - (a.ad.daysRunning ?? 0)).slice(0, 8),
    advertisers: [...byName.values()].filter((r) => r.winners > 0).sort((a, b) => b.winners - a.winners || b.proven - a.proven || b.total - a.total).slice(0, 10),
    words: { winners: median(winners.map(words)), rest: median(rest.map(words)) },
  };
}
