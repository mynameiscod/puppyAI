import { networkName, type DayPoint, type DaySums, type LiveNetwork, type NetworkRow } from '@puppy/shared';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compactCount, compactMoney, count, money, percent, shortDate } from '../lib/format';

type MetricId = 'results' | 'cost' | 'clicks' | 'impressions' | 'ctr';
const VALUE: Record<MetricId, (s: DaySums) => number | null> = {
  results: (s) => s.results, clicks: (s) => s.clicks, impressions: (s) => s.impressions,
  // Without a result or a view there is no cost or rate to show, so the line has a gap.
  cost: (s) => (s.results > 0 ? s.spend / s.results : null),
  ctr: (s) => (s.impressions > 0 ? s.clicks / s.impressions : null),
};

interface TipProps { active?: boolean; payload?: { payload: DayPoint }[]; shown: LiveNetwork[]; show: (s: DaySums) => string; total?: (p: DayPoint) => string }
function Tip({ active, payload, shown, show, total }: TipProps) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="tip">
      <span className="muted">{shortDate(p.date)}</span>
      {shown.map((n) => <div key={n}><i style={{ background: `var(--net-${n})` }} /><b>{p[n] ? show(p[n]) : 'n/a'}</b> {networkName(n)}</div>)}
      {total && shown.length > 1 && <div className="tip-total"><b>{total(p)}</b> together</div>}
    </div>
  );
}

const tick = { fill: 'var(--muted)', fontSize: 12 };
const margin = { top: 10, right: 8, bottom: 0, left: 0 };

/** Two charts on one time line. Spend and leads have different units, so they never share an axis. */
export function TrendChart({ series, networks, currency }: { series: DayPoint[]; networks: NetworkRow[]; currency: string }) {
  const [table, setTable] = useState(false);
  const [metric, setMetric] = useState<MetricId>('results');
  const shown = (['meta', 'google', 'openai'] as const).filter((n) => series.some((p) => p[n] !== null));
  const resultWord = networks.length === 1 ? networks[0]!.resultsLabel : 'Results';
  const labels: Record<MetricId, string> = {
    results: resultWord, cost: `Cost per ${networks.length === 1 ? resultWord.toLowerCase().replace(/s$/, '') : 'result'}`, clicks: 'Clicks', impressions: 'Views', ctr: 'Click rate',
  };
  const full = (v: number | null) => (v === null ? 'n/a' : metric === 'cost' ? money(v, currency) : metric === 'ctr' ? percent(v) : count(v));
  const short = (v: number) => (metric === 'cost' ? compactMoney(v, currency) : metric === 'ctr' ? `${(v * 100).toFixed(1)}%` : compactCount(v));
  const value = (s: DaySums | null) => (s ? VALUE[metric](s) : null);
  const spend = (p: DayPoint) => money((p.meta?.spend ?? 0) + (p.google?.spend ?? 0) + (p.openai?.spend ?? 0), currency);

  return (
    <section className="panel trend" aria-labelledby="trend-title">
      <div className="panel-head">
        <h2 id="trend-title">Day by day</h2>
        <div className="legend">{shown.map((n) => <span key={n}><i style={{ background: `var(--net-${n})` }} />{networkName(n)}</span>)}</div>
        <button className="text-btn" onClick={() => setTable(!table)}>{table ? 'Show charts' : 'Show table'}</button>
      </div>
      <div className="seg wrap" role="group" aria-label="Compare spend with">{(Object.keys(labels) as MetricId[]).map((m) => <button key={m} aria-pressed={metric === m} onClick={() => setMetric(m)}>{labels[m]}</button>)}</div>
      {!shown.length ? <div className="trend-box empty"><p className="muted">Numbers appear here after the first update.</p></div>
        : table ? (
          <div className="trend-box scroll" tabIndex={0}>
            <table className="data">
              <thead><tr><th>Day</th>{shown.flatMap((n) => ['Spend', labels[metric]].map((l) => <th key={n + l} className="num">{shown.length > 1 ? `${networkName(n)} ${l.toLowerCase()}` : l}</th>))}</tr></thead>
              <tbody>{[...series].reverse().map((p) => <tr key={p.date}><td>{shortDate(p.date)}</td>{shown.flatMap((n) => [<td key={`${n}s`} className="num">{money(p[n]?.spend ?? null, currency)}</td>, <td key={`${n}m`} className="num">{full(value(p[n]))}</td>])}</tr>)}</tbody>
            </table>
          </div>
        ) : (
          <div className="trend-box">
            <h3>Spend</h3>
            <div className="plot">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={series} syncId="trend" margin={margin} barCategoryGap="18%">
                  <CartesianGrid vertical={false} stroke="var(--line)" />
                  <XAxis dataKey="date" tick={false} tickLine={false} axisLine={{ stroke: 'var(--line)' }} height={4} />
                  <YAxis tickFormatter={(v: number) => compactMoney(v, currency)} tickLine={false} axisLine={false} tick={tick} tickCount={4} width={58} />
                  <Tooltip cursor={{ fill: 'var(--hover)' }} content={<Tip shown={[...shown]} show={(s) => money(s.spend, currency)} total={spend} />} />
                  {shown.map((n, i) => <Bar key={n} name={networkName(n)} dataKey={(p: DayPoint) => p[n]?.spend ?? null} stackId="s" maxBarSize={24} fill={`var(--net-${n})`} stroke="var(--panel)" strokeWidth={series.length > 14 ? 1 : 2} radius={i === shown.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />)}
                </BarChart>
              </ResponsiveContainer>
            </div>
            <h3>{labels[metric]}</h3>
            <div className="plot">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={series} syncId="trend" margin={margin}>
                  <CartesianGrid vertical={false} stroke="var(--line)" />
                  <XAxis dataKey="date" scale="band" tickFormatter={shortDate} tickLine={false} axisLine={{ stroke: 'var(--line)' }} tick={tick} minTickGap={28} />
                  <YAxis tickFormatter={short} tickLine={false} axisLine={false} tick={tick} tickCount={4} width={58} allowDecimals={metric === 'ctr'} />
                  <Tooltip cursor={{ stroke: 'var(--muted)', strokeWidth: 1 }} content={<Tip shown={[...shown]} show={(s) => full(value(s))} />} />
                  {shown.map((n) => <Line key={n} name={networkName(n)} dataKey={(p: DayPoint) => value(p[n])} stroke={`var(--net-${n})`} strokeWidth={2} dot={{ r: series.length > 14 ? 2 : 4, fill: `var(--net-${n})`, strokeWidth: 0 }} activeDot={{ r: 5, stroke: 'var(--panel)', strokeWidth: 2 }} isAnimationActive={false} />)}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
    </section>
  );
}
