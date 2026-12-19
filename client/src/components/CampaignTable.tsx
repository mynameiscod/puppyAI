import { networkName, type CampaignRow, type DashboardDto } from '@puppy/shared';
import { ArrowDown, ArrowUp, Download, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from 'react-bootstrap';
import { count, money, percent, readable } from '../lib/format';
import { Logo } from './Logo';

type Key = 'name' | 'spend' | 'impressions' | 'clicks' | 'ctr' | 'results' | 'costPerResult';
const COLUMNS: [Key, string][] = [['name', 'Campaign'], ['spend', 'Spend'], ['impressions', 'Views'], ['clicks', 'Clicks'], ['ctr', 'Click rate'], ['results', 'Results'], ['costPerResult', 'Cost each']];
const SHOW_FIRST = 10;

/** Names come from the ad network. A leading = + - or @ would run as a formula in a spreadsheet. */
const cell = (v: string | number | null) => {
  const s = typeof v === 'string' && /^\s*[=+\-@]/.test(v) ? `'${v}` : String(v ?? '');
  return `"${s.replace(/"/g, '""')}"`;
};
function download(rows: CampaignRow[], d: DashboardDto) {
  const lines = [['Campaign', 'Network', 'Account', 'Status', `Spend (${d.currency})`, 'Views', 'Clicks', 'Click rate %', 'Results', `Cost per result (${d.currency})`],
    ...rows.map((c) => [c.name, networkName(c.network), c.account, readable(c.status), c.spend, c.impressions, c.clicks, c.ctr === null ? null : (c.ctr * 100).toFixed(2), c.results, c.costPerResult?.toFixed(2) ?? null])];
  // The mark at the start makes Excel read Telugu and Hindi names correctly.
  const url = URL.createObjectURL(new Blob([`\uFEFF${lines.map((l) => l.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `campaigns-${d.range.from}-to-${d.range.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CampaignTable({ d }: { d: DashboardDto }) {
  const [tab, setTab] = useState<'all' | 'on' | 'off'>('all');
  const [text, setText] = useState('');
  const [sort, setSort] = useState<{ key: Key; down: boolean }>({ key: 'spend', down: true });
  const [all, setAll] = useState(false);
  const found = useMemo(() => {
    const q = text.trim().toLowerCase();
    return d.campaigns.filter((c) => !q || `${c.name} ${c.account}`.toLowerCase().includes(q));
  }, [d.campaigns, text]);
  const rows = useMemo(() => found.filter((c) => tab === 'all' || c.running === (tab === 'on')).sort((a, b) => {
    const [x, y] = [a[sort.key], b[sort.key]];
    // A missing value goes last in both directions, so it never looks like the cheapest.
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)) * (sort.down ? -1 : 1);
  }), [found, tab, sort]);
  const on = found.filter((c) => c.running).length;
  const most = Math.max(...d.campaigns.map((c) => c.spend), 1);
  const visible = all ? rows : rows.slice(0, SHOW_FIRST);
  const tabs = [['all', 'All', found.length], ['on', 'Running', on], ['off', 'Not running', found.length - on]] as const;

  return (
    <section className="panel" aria-labelledby="camps">
      <div className="panel-head"><h2 id="camps">Campaigns</h2>
        <div className="seg" role="group" aria-label="Status">{tabs.map(([id, label, n]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label} {n}</button>)}</div>
        <label className="search small-search"><Search size={17} aria-hidden /><span className="visually-hidden">Search campaigns</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search campaigns" /></label>
        <Button variant="outline-secondary" disabled={!rows.length} onClick={() => download(rows, d)}><Download size={16} aria-hidden /> Export</Button>
      </div>
      {!rows.length ? <p className="muted mb-0">{d.campaigns.length ? 'No campaign matches. Clear the search or choose All.' : 'No campaign ran in this period.'}</p> : (
        <div className="scroll" tabIndex={0}>
          <table className="data camp-table">
            <thead><tr>{COLUMNS.map(([key, label]) => (
              <th key={key} className={key === 'name' ? '' : 'num'} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}>
                <button onClick={() => setSort({ key, down: sort.key === key ? !sort.down : key !== 'name' })}>{label}{sort.key === key && (sort.down ? <ArrowDown size={13} aria-hidden /> : <ArrowUp size={13} aria-hidden />)}</button>
              </th>
            ))}</tr></thead>
            <tbody>{visible.map((c) => (
              <tr key={c.key}>
                <td><span className="cell-name"><Logo id={c.network} name={networkName(c.network)} size={26} /><span><strong>{c.name}</strong><small><i className={`dot ${c.running ? 'on' : ''}`} />{readable(c.status)}, {c.account}</small></span></span></td>
                <td className="num"><span className="spend-bar">{money(c.spend, d.currency)}<i style={{ width: `${(c.spend / most) * 100}%`, background: `var(--net-${c.network})` }} /></span></td>
                <td className="num">{count(c.impressions)}</td><td className="num">{count(c.clicks)}</td><td className="num">{percent(c.ctr)}</td>
                <td className="num">{count(c.results)}</td><td className="num">{money(c.costPerResult, d.currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {rows.length > SHOW_FIRST && <button className="text-btn mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
      <p className="note">Results are leads on Meta and conversions on Google. Campaigns with another goal, such as messages, can show 0.</p>
    </section>
  );
}
