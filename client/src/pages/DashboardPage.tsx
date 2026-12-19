import { networkName, type ActionItem, type DashboardDto, type Evidence, type SessionUser } from '@puppy/shared';
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, CircleAlert, Info, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { SpendChart } from '../components/SpendChart';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { ago, count, money, percent, readable, shortDate } from '../lib/format';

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
  const { data: d, error, loading, reload } = useApi<DashboardDto>(`/dashboard?days=${days}${currency ? `&currency=${currency}` : ''}`);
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
  const stale = loading && (d.range.days !== days || (!!currency && d.currency !== currency));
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
          {d.currencies.length > 1 && <select className="form-select w-auto" aria-label="Currency" value={currency || d.currency} onChange={(e) => setCurrency(e.target.value)}>{d.currencies.map((c) => <option key={c}>{c}</option>)}</select>}
          {owner && <Button variant="outline-secondary" disabled={busy || d.syncing} onClick={() => act(() => http.post('/sync'))}><RefreshCw size={16} className={d.syncing ? 'spin' : ''} /> Update</Button>}
        </div>
      </header>
      {(failed || error) && <div className="alert alert-danger" role="alert">{failed || error}</div>}

      <div className={`stack ${stale ? 'stale' : ''}`}>
        <div className="top-grid">
          <section className="hero" aria-label="Total spend">
            <span>Ad spend</span>
            <strong>{money(d.totals.spend, d.currency)}</strong>
            <Change now={d.totals.spend} before={d.previous.spend} />
            <p className="hero-note">Compared with {shortDate(d.range.previousFrom)} to {shortDate(d.range.previousTo)}. That is {money(d.totals.spend / d.range.days, d.currency)} a day on average.</p>
            <div className="hero-split">
              {d.totals.spend > 0 && d.networks.length > 1 && <span className="share" aria-hidden>{d.networks.filter((n) => n.spend > 0).map((n) => <i key={n.network} style={{ flexGrow: n.spend, background: `var(--net-${n.network})` }} />)}</span>}
              {d.networks.map((n) => <div key={n.network}><Logo id={n.network} name={networkName(n.network)} size={30} /><span>{networkName(n.network)}</span><small>{d.totals.spend > 0 ? `${Math.round((n.spend / d.totals.spend) * 100)}%` : ''}</small><b>{money(n.spend, d.currency)}</b></div>)}
            </div>
          </section>
          <section className="panel" aria-labelledby="today">
            <div className="panel-head"><h2 id="today">What needs you today</h2>{d.actions.length > 3 && <button className="text-btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `Show all ${d.actions.length}`}</button>}</div>
            <ul className="actions">{actions.map((a) => <Action key={a.id} item={a} />)}</ul>
          </section>
        </div>

        <dl className="stats panel">
          <div><dt>Views</dt><dd>{count(d.totals.impressions)}</dd><Change now={d.totals.impressions} before={d.previous.impressions} good="up" /></div>
          <div><dt>Clicks</dt><dd>{count(d.totals.clicks)}</dd><Change now={d.totals.clicks} before={d.previous.clicks} good="up" /></div>
          <div><dt>Click rate</dt><dd>{percent(d.totals.ctr)}</dd><Change now={d.totals.ctr} before={d.previous.ctr} good="up" /></div>
          <div><dt>Cost per click</dt><dd>{money(d.totals.cpc, d.currency, 2)}</dd><Change now={d.totals.cpc} before={d.previous.cpc} good="down" /></div>
        </dl>

        <SpendChart series={d.series} currency={d.currency} />

        <section className="panel" aria-labelledby="nets">
          <div className="panel-head"><h2 id="nets">Networks side by side</h2></div>
          <div className="scroll" tabIndex={0}>
            <table className="data">
              <thead><tr><th>Network</th><th className="num">Spend</th><th className="num">Clicks</th><th className="num">Click rate</th><th className="num">Results</th><th className="num">Cost per result</th></tr></thead>
              <tbody>{d.networks.map((n) => (
                <tr key={n.network}>
                  <td><span className="cell-name"><Logo id={n.network} name={networkName(n.network)} size={30} /><span><strong>{networkName(n.network)}</strong><small>{n.accounts} {n.accounts === 1 ? 'account' : 'accounts'}</small></span></span></td>
                  <td className="num">{money(n.spend, d.currency)}</td><td className="num">{count(n.clicks)}</td><td className="num">{percent(n.ctr)}</td>
                  <td className="num">{count(n.results)} {n.resultsLabel.toLowerCase()}</td><td className="num">{money(n.costPerResult, d.currency)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="note">Each network counts its own results in its own way, so these are not added together. A cheaper result is not always a paying customer.</p>
        </section>

        <div className="two">
          <section className="panel" aria-labelledby="camps">
            <div className="panel-head"><h2 id="camps">Top campaigns by spend</h2></div>
            {d.campaigns.length ? (
              <div className="scroll" tabIndex={0}>
                <table className="data">
                  <thead><tr><th>Campaign</th><th className="num">Spend</th><th className="num">Results</th><th className="num">Cost each</th></tr></thead>
                  <tbody>{d.campaigns.map((c) => (
                    <tr key={c.key}>
                      <td><span className="cell-name"><Logo id={c.network} name={networkName(c.network)} size={26} /><span><strong>{c.name}</strong><small>{readable(c.status)}</small></span></span></td>
                      <td className="num">{money(c.spend, d.currency)}</td><td className="num">{count(c.results)}</td><td className="num">{money(c.costPerResult, d.currency)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="muted">No campaign ran in this period.</p>}
          </section>
          <section className="panel" aria-labelledby="accts">
            <div className="panel-head"><h2 id="accts">Account health</h2></div>
            <ul className="health">{d.accounts.map((a) => {
              const [tone, label] = a.health === 'problem' ? ['warn', a.healthNote]
                : a.syncState === 'error' ? ['warn', 'Not updated']
                : a.impressionsLastDay === null ? ['quiet', 'Connecting']
                : a.impressionsLastDay === 0 ? ['quiet', 'No ads yesterday'] : ['good', 'Running'];
              return (
                <li key={a.id}>
                  <Logo id={a.network} name={networkName(a.network)} size={34} />
                  <span><strong>{a.name}</strong><small className="muted">{a.impressionsLastDay === null ? 'Waiting for the first update' : `${count(a.impressionsLastDay)} views yesterday`}</small></span>
                  <span className={`pill ${tone}`}>{label}</span>
                </li>
              );
            })}</ul>
          </section>
        </div>
      </div>
    </div>
  );
}
