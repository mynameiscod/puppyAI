export const money = (n: number | null, currency: string, digits = 0) =>
  n === null ? 'n/a' : new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(n);
export const compactMoney = (n: number, currency: string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const count = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(n);
export const compactCount = (n: number) => new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const percent = (n: number | null) => (n === null ? 'n/a' : `${(n * 100).toFixed(2)}%`);
/** Dates arrive as plain YYYY-MM-DD, so they are formatted in UTC to stop them moving by a day. */
export const shortDate = (d: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} hr ago`;
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}
/** "ACTIVE" and "CAMPAIGN_PAUSED" arrive from the networks in their own spelling. */
export const readable = (s: string) => {
  const t = s.replace(/_/g, ' ').toLowerCase();
  return t === 'enabled' ? 'Active' : t ? t[0]!.toUpperCase() + t.slice(1) : 'Not reported';
};
