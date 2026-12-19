import { networkName, type ActionItem, type DashboardDto, type Evidence, type Insight, type LiveNetwork, type NetworkRow, type SessionUser } from '@puppy/shared';
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, CircleAlert, CircleCheck, Info, Layers, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, Dropdown } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { CampaignTable } from '../components/CampaignTable';
import { Logo } from '../components/Logo';
import { TrendChart } from '../components/TrendChart';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { ago, count, money, percent, shortDate } from '../lib/format';

const EVIDENCE: Record<Evidence, string> = { fact: 'Seen in your data', check: 'Worth checking', missing: 'Data missing' };
const ICON = { critical: CircleAlert, warning: AlertTriangle, info: Info };

/** `good` says which direction is good news. Spend going up is neither, so it stays neutral. */
function Change({ now, before, good }: { now: number | null; before: number | null; good?: 'up' | 'down' }) {
  if (now === null || !before) return <span className="change">No earlier data to compare</span>;
  const diff = now / before - 1;
  if (Math.abs(diff) < 0.005) return <span className="change">Same as the period before</span>;
  const up = diff > 0;
  const Arrow = up ? ArrowUpRight : ArrowDownRight;
  const tone = !good ? '' : (good === 'up') === up ? 'better' : 'worse';
  return <span className={`change ${tone}`}><Arrow size={16} aria-hidden />{up ? 'Up' : 'Down'} {Math.abs(diff * 100).toFixed(0)}%<span className="visually-hidden"> against the period before</span></span>;
}

function Action({ item }: { item: ActionItem }) {
  const Icon = ICON[item.severity];
  return (
    <li className={`action ${item.severity}`}>
      <Icon size={20} aria-hidden />
      <div>
        <strong>{item.title}</strong><p>{item.detail}</p>
        <span className="evidence">{EVIDENCE[item.evidence]}</span>
        {item.link && <Link to={item.link}>{item.linkLabel} <ArrowRight size={14} aria-hidden /></Link>}
      </div>
    </li>
  );
}

const INSIGHT_ICON = { good: CircleCheck, watch: AlertTriangle, info: Info };
function Insights({ items }: { items: Insight[] }) {
  const [all, setAll] = useState(false);
  return (
    <section className="panel" aria-labelledby="stands-out">
      <div className="panel-head"><h2 id="stands-out">What stands out</h2>{items.length > 4 && <button className="text-btn" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}</div>
      {items.length ? <ul className="actions">{(all ? items : items.slice(0, 4)).map((i) => {
        const Icon = INSIGHT_ICON[i.tone];
        return <li key={i.id} className={`action ${i.tone === 'good' ? 'good' : i.tone === 'watch' ? 'warning' : ''}`}><Icon size={20} aria-hidden /><div><strong>{i.title}</strong><p className="mb-0">{i.detail}</p></div></li>;
      })}</ul> : <p className="muted mb-0">Nothing unusual in this period, or too few results to judge fairly.</p>}
    </section>
  );
}

/** One filter for the whole page, so every number below always describes the same accounts. */
function AccountFilter({ d, value, onChange }: { d: DashboardDto; value: string[]; onChange: (ids: string[]) => void }) {
  const toggle = (id: string) => {
    const base = value.length ? value : d.choices.map((c) => c.id);
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    onChange(next.length === d.choices.length ? [] : next);
  };
  const only = d.choices.filter((c) => value.includes(c.id));
  return (
    <Dropdown autoClose="outside">
      <Dropdown.Toggle variant="outline-secondary"><Layers size={16} aria-hidden /> {!only.length ? `All ${d.choices.length} accounts` : only.length === 1 ? only[0]!.name : `${only.length} of ${d.choices.length} accounts`}</Dropdown.Toggle>
      <Dropdown.Menu align="end" className="pick-menu">
        <button className="text-btn" disabled={!value.length} onClick={() => onChange([])}>Show all accounts</button>
        {d.choices.map((c) => {
          const on = !value.length || value.includes(c.id);
          return (
            <div key={c.id} className="pick-row">
              <label><input className="form-check-input" type="checkbox" checked={on} disabled={on && value.length === 1} onChange={() => toggle(c.id)} /><Logo id={c.network} name={networkName(c.network)} size={24} /><span>{c.name}</span></label>
              <button className="text-btn" onClick={() => onChange([c.id])} aria-label={`Show only ${c.name}`}>Only</button>
            </div>
          );
        })}
      </Dropdown.Menu>
    </Dropdown>
  );
}

const rate = (a: number, b: number) => (b > 0 ? percent(a / b) : 'n/a');
function Funnel({ n, pick }: { n: NetworkRow; pick: ReactNode }) {
  const steps = [
    { label: 'Views', value: n.impressions, note: 'Times your ads were shown' },
    { label: 'Clicks', value: n.clicks, note: `${rate(n.clicks, n.impressions)} of views` },
    { label: n.resultsLabel, value: n.results, note: `${rate(n.results, n.clicks)} of clicks` },
  ];
  return (
    <section className="panel" aria-labelledby="funnel">
      <div className="panel-head"><h2 id="funnel">From view to {n.network === 'meta' ? 'lead' : 'conversion'}</h2>{pick}</div>
      <ol className="funnel">
        {steps.map((s) => <li key={s.label}><i aria-hidden /><div><span>{s.label}</span><strong>{count(s.value)}</strong><small>{s.note}</small></div></li>)}
        <li className="unknown"><i aria-hidden /><div><span>Paying customers</span><strong>Not measured yet</strong><small>Needs your CRM and payments</small></div></li>
      </ol>
      <p className="note">The shape shows the order of steps. It is not drawn to scale.</p>
    </section>
  );
}

function TopCampaigns({ d, n }: { d: DashboardDto; n: NetworkRow }) {
  const rows = d.campaigns.filter((c) => c.network === n.network && c.results > 0).sort((a, b) => b.results - a.results).slice(0, 6);
  const what = n.resultsLabel.toLowerCase();
  return (
    <section className="panel" aria-labelledby="top">
      <div className="panel-head"><h2 id="top">Campaigns with most {what}</h2></div>
      {rows.length ? <ol className="bars">{rows.map((c) => (
        <li key={c.key}>
          <span>{c.name}</span><b>{count(c.results)}</b>
          <div aria-hidden><i style={{ width: `${(c.results / rows[0]!.results) * 100}%`, background: `var(--net-${c.network})` }} /></div>
          <small>{money(c.costPerResult, d.currency)} each</small>
        </li>
      ))}</ol> : <p className="muted mb-0">No {what} were counted in this period.</p>}
    </section>
  );
}

function Welcome({ owner, onDemo, busy, error }: { owner: boolean; onDemo: () => void; busy: boolean; error: string }) {
  return (
    <section className="welcome">
      <div>
        <h1>Connect your first ad account</h1>
        <p>Sign in to Meta or Google, choose your accounts, and the last 90 days of spend are read in.</p>
        {owner ? <div className="d-flex flex-wrap gap-2">
          <Link className="btn btn-lg btn-sun" to="/networks">Choose a network <ArrowRight size={18} aria-hidden /></Link>
          <Button size="lg" variant="outline-light" disabled={busy} onClick={onDemo}>{busy ? 'Loading…' : 'Look around with sample data'}</Button>
        </div> : <p className="mb-0">Ask the workspace owner to connect one.</p>}
        {error && <p className="mt-3 mb-0" role="alert">{error}</p>}
      </div>
      <div className="welcome-logos" aria-hidden><Logo id="meta" name="Meta" size={104} /><Logo id="google" name="Google" size={104} /></div>
    </section>
  );
}

export function DashboardPage({ user }: { user: SessionUser }) {
  const [days, setDays] = useState(30);
  const [currency, setCurrency] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [focus, setFocus] = useState<LiveNetwork | null>(null);
  const { data: d, error, loading, reload } = useApi<DashboardDto>(`/dashboard?days=${days}${currency ? `&currency=${currency}` : ''}${accounts.length ? `&accounts=${accounts.join(',')}` : ''}`);
  usePolling(!!d?.syncing, reload);
  const owner = user.role === 'owner';
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setFailed('');
    try { await run(); await reload(); } catch (e) { setFailed(errorText(e)); } finally { setBusy(false); }
  };

  if (!d) {
    return (
      <div className="page"><div className="panel empty">
        {error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}
      </div></div>
    );
  }
  if (d.mode === 'empty') {
    const pending = d.actions.filter((a) => a.link);
    return (
      <div className="page">
        <Welcome owner={owner} busy={busy} error={failed} onDemo={() => act(() => http.post('/demo'))} />
        {pending.length > 0 && <ul className="panel actions mt-4">{pending.map((a) => <Action key={a.id} item={a} />)}</ul>}
      </div>
    );
  }

  const actions = showAll ? d.actions : d.actions.slice(0, 3);
  // While another period or currency loads, dim the old numbers so they are not read as the new ones.
  const stale = loading && (d.range.days !== days || (!!currency && d.currency !== currency) || [...d.selected].sort().join() !== [...accounts].sort().join());
  // Each network counts results its own way, so the funnel and the ranking look at one network at a time.
  const net = d.networks.find((n) => n.network === focus) ?? [...d.networks].sort((a, b) => b.spend - a.spend)[0];
  const several = d.networks.length > 1;
  return (
    <div className="page">
      {d.mode === 'demo' && (
        <div className="demo-bar" role="note">
          <span><b>Sample data.</b> Every account and number here is invented.</span>
          {owner && <span className="d-flex gap-3"><Link to="/networks">Connect a real account</Link><button className="text-btn" disabled={busy} onClick={() => act(() => http.delete('/demo'))}>Clear</button></span>}
        </div>
      )}
      <header className="page-head">
        <div><h1>Overview</h1><p className="muted">{shortDate(d.range.from)} to {shortDate(d.range.to)}, full days only. {d.syncing ? 'Updating now…' : `Updated ${ago(d.lastSyncedAt)}.`}</p></div>
        <div className="controls">
          <div className="seg" role="group" aria-label="Period">{[7, 14, 30].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div>
          {d.choices.length > 1 && <AccountFilter d={d} value={accounts} onChange={setAccounts} />}
          {d.currencies.length > 1 && <select className="form-select w-auto" aria-label="Currency" value={currency || d.currency} onChange={(e) => { setCurrency(e.target.value); setAccounts([]); }}>{d.currencies.map((c) => <option key={c}>{c}</option>)}</select>}
          {owner && <Button variant="outline-secondary" disabled={busy || d.syncing} onClick={() => act(() => http.post('/sync'))}><RefreshCw size={16} className={d.syncing ? 'spin' : ''} /> Update</Button>}
        </div>
      </header>
      {(failed || error) && <div className="alert alert-danger" role="alert">{failed || error}</div>}

      <div className={`stack ${stale ? 'stale' : ''}`}>
        <div className="kpis">
          <section className="kpi lead-kpi" aria-label="Total spend">
            <span>Ad spend</span><strong>{money(d.totals.spend, d.currency)}</strong><Change now={d.totals.spend} before={d.previous.spend} />
            {several && d.totals.spend > 0 && <span className="share" aria-hidden>{d.networks.filter((n) => n.spend > 0).map((n) => <i key={n.network} style={{ flexGrow: n.spend, background: `var(--net-${n.network})` }} />)}</span>}
            <small>{money(d.totals.spend / d.range.days, d.currency)} a day on average</small>
          </section>
          <dl className={`kpi-grid ${several ? '' : 'three'}`}>
            {d.networks.map((n) => {
              const one = n.network === 'meta' ? 'lead' : 'conversion';
              return [
                <div className="kpi" key={`${n.network}r`}><dt>{several && <i className="key" style={{ background: `var(--net-${n.network})` }} />}{several ? `${networkName(n.network).split(' ')[0]} ${n.resultsLabel.toLowerCase()}` : n.resultsLabel}</dt><dd>{count(n.results)}</dd><Change now={n.results} before={n.previousResults} good="up" /></div>,
                <div className="kpi" key={`${n.network}c`}><dt>{several && <i className="key" style={{ background: `var(--net-${n.network})` }} />}Cost per {one}</dt><dd>{money(n.costPerResult, d.currency)}</dd><Change now={n.costPerResult} before={n.previousCostPerResult} good="down" /></div>,
              ];
            })}
            <div className="kpi"><dt>Views</dt><dd>{count(d.totals.impressions)}</dd><Change now={d.totals.impressions} before={d.previous.impressions} good="up" /></div>
            <div className="kpi"><dt>Clicks</dt><dd>{count(d.totals.clicks)}</dd><Change now={d.totals.clicks} before={d.previous.clicks} good="up" /></div>
            <div className="kpi"><dt>Click rate</dt><dd>{percent(d.totals.ctr)}</dd><Change now={d.totals.ctr} before={d.previous.ctr} good="up" /></div>
            <div className="kpi"><dt>Cost per click</dt><dd>{money(d.totals.cpc, d.currency, 2)}</dd><Change now={d.totals.cpc} before={d.previous.cpc} good="down" /></div>
          </dl>
        </div>

        <div className="split wide-left">
          <TrendChart series={d.series} networks={d.networks} currency={d.currency} />
          {net && <Funnel n={net} pick={several && <div className="seg" role="group" aria-label="Network">{d.networks.map((n) => <button key={n.network} aria-pressed={net.network === n.network} onClick={() => setFocus(n.network)}>{networkName(n.network).split(' ')[0]}</button>)}</div>} />}
        </div>

        <div className="split even">
          <section className="panel" aria-labelledby="today">
            <div className="panel-head"><h2 id="today">What needs you today</h2>{d.actions.length > 3 && <button className="text-btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${d.actions.length}`}</button>}</div>
            <ul className="actions">{actions.map((a) => <Action key={a.id} item={a} />)}</ul>
          </section>
          <Insights items={d.insights} />
        </div>

        <div className="split wide-left">
          <section className="panel" aria-labelledby="accts">
            <div className="panel-head"><h2 id="accts">Accounts</h2></div>
            <div className="scroll" tabIndex={0}>
              <table className="data">
                <thead><tr><th>Account</th><th className="num">Spend</th><th className="num">Clicks</th><th className="num">Click rate</th><th className="num">Results</th><th className="num">Cost each</th></tr></thead>
                <tbody>{d.accounts.map((a) => {
                  const [tone, label] = a.health === 'problem' ? ['warn', a.healthNote]
                    : a.syncState === 'error' ? ['warn', 'Not updated']
                    : a.impressionsLastDay === null ? ['quiet', 'Connecting']
                    : a.impressionsLastDay === 0 ? ['quiet', 'No ads yesterday'] : ['good', 'Running'];
                  return (
                    <tr key={a.id}>
                      <td><span className="cell-name"><Logo id={a.network} name={networkName(a.network)} size={30} /><span><strong>{a.name}</strong><span className={`pill ${tone}`}>{label}</span></span></span></td>
                      <td className="num">{money(a.spend, d.currency)}</td><td className="num">{count(a.clicks)}</td><td className="num">{percent(a.ctr)}</td>
                      <td className="num">{count(a.results)}</td><td className="num">{money(a.costPerResult, d.currency)}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          </section>
          {net && <TopCampaigns d={d} n={net} />}
        </div>

        <CampaignTable d={d} />
      </div>
    </div>
  );
}
