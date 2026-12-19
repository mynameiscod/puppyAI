import { networkName, type DayPoint, type LiveNetwork } from '@puppy/shared';
import { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compactMoney, money, shortDate } from '../lib/format';

interface TipProps { active?: boolean; payload?: { payload: DayPoint }[]; currency: string; shown: LiveNetwork[] }
function Tip({ active, payload, currency, shown }: TipProps) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="tip">
      <span className="muted">{shortDate(p.date)}</span>
      {shown.map((n) => <div key={n}><i style={{ background: `var(--net-${n})` }} /><b>{money(p[n], currency)}</b> {networkName(n)}</div>)}
      {shown.length > 1 && <div className="tip-total"><b>{money((p.meta ?? 0) + (p.google ?? 0), currency)}</b> together</div>}
    </div>
  );
}

export function SpendChart({ series, currency }: { series: DayPoint[]; currency: string }) {
  const [table, setTable] = useState(false);
  const shown = (['meta', 'google'] as const).filter((n) => series.some((p) => p[n] !== null));
  return (
    <section className="panel" aria-labelledby="spend-title">
      <div className="panel-head">
        <h2 id="spend-title">Spend per day</h2>
        <div className="legend">{shown.map((n) => <span key={n}><i style={{ background: `var(--net-${n})` }} />{networkName(n)}</span>)}</div>
        <button className="text-btn" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>
      </div>
      {!shown.length ? <div className="chart-box empty"><p className="muted">Numbers appear here after the first update.</p></div>
        : table ? (
          <div className="chart-box scroll" tabIndex={0}>
            <table className="data">
              <thead><tr><th>Day</th>{shown.map((n) => <th key={n} className="num">{networkName(n)}</th>)}</tr></thead>
              <tbody>{[...series].reverse().map((p) => <tr key={p.date}><td>{shortDate(p.date)}</td>{shown.map((n) => <td key={n} className="num">{money(p[n], currency)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        ) : (
          <div className="chart-box">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="18%">
                <CartesianGrid vertical={false} stroke="var(--line)" />
                <XAxis dataKey="date" tickFormatter={shortDate} tickLine={false} axisLine={{ stroke: 'var(--line)' }} tick={{ fill: 'var(--muted)', fontSize: 12 }} minTickGap={28} />
                <YAxis tickFormatter={(v: number) => compactMoney(v, currency)} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)', fontSize: 12 }} width={58} />
                <Tooltip cursor={{ fill: 'var(--hover)' }} content={<Tip currency={currency} shown={[...shown]} />} />
                {shown.map((n, i) => <Bar key={n} dataKey={n} stackId="s" maxBarSize={24} fill={`var(--net-${n})`} stroke="var(--panel)" strokeWidth={series.length > 14 ? 1 : 2} radius={i === shown.length - 1 ? [5, 5, 0, 0] : 0} isAnimationActive={false} />)}
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
    </section>
  );
}
