/** Calendar dates are plain YYYY-MM-DD strings: ad networks report by account-local day, not by instant. */
export function todayIn(timezone: string, now = new Date()): string {
  const format = (tz: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  try { return format(timezone); } catch { return format('Asia/Kolkata'); }
}

/** The moment a calendar day begins in a time zone. */
export function dayStart(date: string, timezone: string): Date {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  const ahead = (at: number) => {
    const format = (timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
    let parts: Intl.DateTimeFormatPart[];
    try { parts = format(timezone); } catch { parts = format('Asia/Kolkata'); }
    const p = (type: string) => Number(parts.find((x) => x.type === type)!.value);
    return Date.UTC(p('year'), p('month') - 1, p('day'), p('hour'), p('minute'), p('second')) - at;
  };
  // Twice, because the clock may change between the two moments.
  return new Date(midnight - ahead(midnight - ahead(midnight)));
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
