import type { AdRow, LiveNetwork } from '@puppy/shared';
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { compactMoney, count, money } from '../lib/format';

export const PROVEN = 10;
const MOST = 12;
function useNarrow() {
  const query = '(max-width: 639px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const on = () => setNarrow(list.matches);
    list.addEventListener('change', on);
    return () => list.removeEventListener('change', on);
  }, []);
  return narrow;
}
const cut = (s: string, n = 26) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function Tip({ active, payload, currency, what }: { active?: boolean; payload?: { payload: AdRow }[]; currency: string; what: string }) {
  const ad = payload?.[0]?.payload;
  if (!active || !ad) return null;
  return (
    <div className="tip">
      <strong className="d-block">{ad.name}</strong>
      <span className="muted d-block">{ad.campaign} › {ad.adset}</span>
      <b>{money(ad.costPerResult, currency)}</b> per {what}<br />
      {count(ad.results)} {what}s from {money(ad.spend, currency)}
    </div>
  );
}

/** Ranks ads inside one network only. An ad needs 10 results before its cost is fair to compare. */
export function CostChart({ ads, network, label, currency, average }: { ads: AdRow[]; network: LiveNetwork; label: string; currency: string; average: number | null }) {
  const [table, setTable] = useState(false);
  // The ads with most results, then cheapest first, so one tiny ad cannot top the list by luck.
  const shown = ads.filter((a) => a.results >= PROVEN && a.costPerResult !== null)
    .sort((a, b) => b.results - a.results).slice(0, MOST)
    .sort((a, b) => a.costPerResult! - b.costPerResult!);
  const left = ads.filter((a) => a.spend > 0 && a.results < PROVEN).length;
  // Ads are often named the same in different campaigns, so the campaign goes under the name when there is more than one.
  const twoLines = new Set(shown.map((a) => a.campaignKey)).size > 1;
  const narrow = useNarrow();
  const chars = narrow ? 14 : 26;
  const NameTick = ({ x, y, payload }: { x?: number; y?: number; payload?: { value: string } }) => {
    const ad = shown.find((a) => a.key === payload?.value);
    if (!ad) return null;
    return (
      <text x={x} y={y} textAnchor="end" fontSize={narrow ? 11 : 13} fill="var(--ink)">
        <title>{`${ad.name} (${ad.campaign})`}</title>
        <tspan x={x} dy={twoLines ? -2 : 4}>{cut(ad.name, chars)}</tspan>
        {twoLines && <tspan x={x} dy={14} fontSize={11} fill="var(--muted)">{cut(ad.campaign, chars + 4)}</tspan>}
      </text>
    );
  };

  return (
    <section className="panel" aria-labelledby="cost-title">
      <div className="panel-head">
        <h2 id="cost-title">Cost per {label}, by ad</h2>
        {shown.length > 1 && <button className="text-btn" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>}
      </div>
      {shown.length < 2 ? (
        <p className="muted mb-0">Not enough {label}s yet to compare ads fairly. An ad needs {PROVEN} {label}s in this period before Puppy ranks it.</p>
      ) : table ? (
        <div className="scroll" tabIndex={0}>
          <table className="data">
            <thead><tr><th>Ad</th><th className="num">Cost per {label}</th><th className="num">{label[0]!.toUpperCase() + label.slice(1)}s</th><th className="num">Spend</th></tr></thead>
            <tbody>{shown.map((a) => <tr key={a.key}><td>{a.name}<small className="d-block muted">{a.adset}</small></td><td className="num">{money(a.costPerResult, currency)}</td><td className="num">{count(a.results)}</td><td className="num">{money(a.spend, currency)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="cost-plot" style={{ height: shown.length * (twoLines ? 46 : 38) + 44 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={shown} layout="vertical" margin={{ top: 18, right: 24, bottom: 0, left: 0 }} barCategoryGap="30%">
              <CartesianGrid horizontal={false} stroke="var(--line)" />
              <XAxis type="number" tickFormatter={(v: number) => compactMoney(v, currency)} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)', fontSize: 12 }} tickCount={5} />
              <YAxis type="category" dataKey="key" tickLine={false} axisLine={{ stroke: 'var(--line)' }} tick={<NameTick />} width={narrow ? 104 : 190} interval={0} />
              <Tooltip cursor={{ fill: 'var(--hover)' }} content={<Tip currency={currency} what={label} />} />
              {average !== null && <ReferenceLine x={average} stroke="var(--muted)" strokeDasharray="4 4" label={{ value: `Average ${money(average, currency)}`, position: 'top', fill: 'var(--muted)', fontSize: 12 }} />}
              <Bar dataKey="costPerResult" fill={`var(--net-${network})`} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="note">Shorter is cheaper. {left > 0 && `${left} ${left === 1 ? 'ad has' : 'ads have'} fewer than ${PROVEN} ${label}s and ${left === 1 ? 'is' : 'are'} left out. `}A cheap {label} is only good if the person becomes a customer.</p>
    </section>
  );
}
