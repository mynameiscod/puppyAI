import type { AlertDto, BriefDto, BriefTotals, PerformanceDto } from '@puppy/shared';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BellRing, Check, Lightbulb, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { PerfTabs } from '../components/PerfTabs';
import { errorText, http, useApi } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

function Change({ now, before, good }: { now: number | null; before: number | null; good: 'up' | 'down' }) {
  if (now === null || !before) return <span className="change">No week before to compare</span>;
  const diff = now / before - 1;
  if (Math.abs(diff) < 0.005) return <span className="change">Same as the week before</span>;
  const up = diff > 0;
  const Arrow = up ? ArrowUpRight : ArrowDownRight;
  return <span className={`change ${(good === 'up') === up ? 'better' : 'worse'}`}><Arrow size={16} aria-hidden />{up ? 'Up' : 'Down'} {Math.abs(diff * 100).toFixed(0)}% on the week before</span>;
}

function Tiles({ b }: { b: BriefDto }) {
  const t = (x: BriefTotals) => x;
  const y = t(b.yesterday), w = t(b.last7), p = t(b.previous7);
  return (
    <div className="perf-tiles">
      <section className="kpi" aria-label="Yesterday">
        <h2 className="kpi-title">Yesterday, {shortDate(b.day)}</h2>
        <dl className="kpi-row">
          <div><dt>Spent</dt><dd>{money(y.spend, b.currency)}</dd></div>
          <div><dt>Leads</dt><dd>{count(y.leads)}</dd></div>
          <div><dt>Per lead</dt><dd>{money(y.costPerLead, b.currency)}</dd></div>
        </dl>
      </section>
      <section className="kpi" aria-label="Last 7 days">
        <h2 className="kpi-title">Last 7 days</h2>
        <dl className="kpi-row">
          <div><dt>Spent</dt><dd>{money(w.spend, b.currency)}</dd><Change now={w.spend} before={p.spend} good="up" /></div>
          <div><dt>Leads</dt><dd>{count(w.leads)}</dd><Change now={w.leads} before={p.leads} good="up" /></div>
          <div><dt>Per lead</dt><dd>{money(w.costPerLead, b.currency)}</dd><Change now={w.costPerLead} before={p.costPerLead} good="down" /></div>
        </dl>
      </section>
    </div>
  );
}

/** Spent so far, where the month is heading, and the ceiling, on one line. */
function Budget({ b, owner }: { b: BriefDto; owner: boolean }) {
  const { spend, projected, budget, label, daysLeft } = b.month;
  const top = Math.max(spend, projected, budget ?? 0) * 1.08 || 1;
  const at = (n: number) => `${Math.min(100, (n / top) * 100)}%`;
  const over = budget != null && projected > budget;
  return (
    <section className="panel perf-budget" aria-label={`${label} budget`}>
      <div className="panel-head">
        <h2>{label}</h2>
        <small className="muted">{daysLeft} day{daysLeft === 1 ? '' : 's'} left</small>
      </div>
      <div className="meter" role="img" aria-label={`${money(spend, b.currency)} spent; on pace for ${money(projected, b.currency)}${budget ? `; ceiling ${money(budget, b.currency)}` : ''}`}>
        <span className={`meter-pace${over ? ' over' : ''}`} style={{ width: at(projected) }} />
        <span className="meter-spent" style={{ width: at(spend) }} />
        {budget != null && <span className="meter-cap" style={{ left: at(budget) }} />}
      </div>
      <dl className="meter-legend">
        <div><dt><i className="key spent" />Spent so far</dt><dd>{money(spend, b.currency)}</dd></div>
        <div><dt><i className={`key pace${over ? ' over' : ''}`} />On pace for</dt><dd className={over ? 'text-danger' : undefined}>{money(projected, b.currency)}</dd></div>
        <div><dt><i className="key cap" />Monthly ceiling</dt><dd>{budget != null ? money(budget, b.currency) : owner ? <Link to="/performance/settings">Set one</Link> : 'Not set'}</dd></div>
      </dl>
    </section>
  );
}

function Alerts({ alerts, onChange }: { alerts: AlertDto[]; onChange: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const open = alerts.filter((a) => !a.dismissed).sort((a, b) => Number(b.urgent) - Number(a.urgent) || b.at.localeCompare(a.at));
  const list = showAll ? [...open, ...alerts.filter((a) => a.dismissed)] : open;
  const dismiss = async (id: string) => {
    try { await http.post(`/performance/alerts/${id}/dismiss`); onChange(); } catch (e) { window.alert(errorText(e)); }
  };
  return (
    <section className="panel" aria-label="Alerts">
      <div className="panel-head">
        <h2><BellRing size={18} aria-hidden /> Alerts</h2>
        {alerts.some((a) => a.dismissed) && <button className="text-btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Hide done' : 'Show done'}</button>}
      </div>
      {!list.length ? <p className="muted mb-0"><Check size={16} aria-hidden /> Nothing needs you right now. Puppy checks every hour.</p> : (
        <ul className="alerts">
          {list.map((a) => (
            <li key={a.id} className={`${a.urgent ? 'urgent' : ''}${a.dismissed ? ' done' : ''}`}>
              <AlertTriangle size={18} aria-hidden />
              <span><b>{a.title}</b><span>{a.detail}</span><small className="muted">{a.urgent ? 'Urgent' : 'Worth a look'} · {shortDate(a.day)}</small></span>
              {!a.dismissed && <Button size="sm" variant="outline-secondary" onClick={() => dismiss(a.id)}>Done</Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Campaigns({ b }: { b: BriefDto }) {
  const crm = !!b.crm;
  const m = (n: number | null) => money(n, b.currency);
  return (
    <section className="panel" aria-label="Campaigns, last 30 days">
      <div className="panel-head">
        <h2>Campaigns, last 30 days</h2>
        {crm ? <small className="muted">Qualified and won come from your CRM, matched by campaign.</small> : <small className="muted">Connect your CRM to see which campaigns bring paying customers.</small>}
      </div>
      {!b.campaigns.length ? <p className="muted mb-0">No spend in the last 30 days.</p> : (
        <div className="scroll">
          <table className="data perf-table">
            <thead><tr>
              <th scope="col">Campaign</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Leads</th><th scope="col" className="num">Per lead</th>
              {crm && <><th scope="col" className="num">In CRM</th><th scope="col" className="num">Qualified</th><th scope="col" className="num">Per qualified</th><th scope="col" className="num">Won</th><th scope="col" className="num">Per won</th></>}
            </tr></thead>
            <tbody>{b.campaigns.map((c) => (
              <tr key={c.key}>
                <th scope="row"><span className="camp-name"><Logo id={c.network} name={c.network} size={16} /> {c.name}</span>{!c.running && <small className="muted"> · not running</small>}</th>
                <td className="num">{m(c.spend)}</td><td className="num">{count(c.leads)}</td><td className="num">{m(c.costPerLead)}</td>
                {crm && c.crm && <><td className="num">{count(c.crm.leads)}</td><td className="num">{count(c.crm.qualified)}</td><td className="num">{m(c.crm.costPerQualified)}</td><td className="num">{count(c.crm.won)}</td><td className="num">{m(c.crm.costPerWon)}</td></>}
              </tr>
            ))}</tbody>
            {b.crm && (
              <tfoot><tr>
                <th scope="row">All campaigns</th><td className="num">{m(b.campaigns.reduce((s, c) => s + c.spend, 0))}</td><td className="num">{count(b.campaigns.reduce((s, c) => s + c.leads, 0))}</td><td />
                <td className="num">{count(b.crm.leads)}</td><td className="num">{count(b.crm.qualified)}</td><td className="num">{m(b.crm.costPerQualified)}</td><td className="num">{count(b.crm.won)}</td><td className="num">{m(b.crm.costPerWon)}</td>
              </tr></tfoot>
            )}
          </table>
        </div>
      )}
      {b.crm && b.crm.unmatched > 0 && <p className="note">{count(b.crm.unmatched)} more CRM lead{b.crm.unmatched === 1 ? '' : 's'} in these 30 days came from other sources, such as the website or walk-ins, or from campaigns with other names. The owner can link those names under Settings and CRM.</p>}
    </section>
  );
}

export function PerformancePage({ owner }: { owner: boolean }) {
  const { data: d, error, reload } = useApi<PerformanceDto>('/performance');
  if (!d) {
    return <div className="page"><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  }
  const b = d.brief;
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Performance</h1><p className="muted">Puppy checks your ads every hour, like a performance marketer would, and tells you what needs attention. It changes nothing in your ad accounts by itself.</p></div>
        {owner && <div className="controls"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
      </header>
      <PerfTabs />
      {d.mode === 'demo' && <p className="alert alert-info">These are sample numbers. Connect your ad accounts to see your own.</p>}
      {!b ? (
        <div className="panel empty"><p>Connect an ad account to get your daily brief.</p><Link className="btn btn-primary" to="/networks">Connect ad accounts</Link></div>
      ) : (
        <div className="perf">
          <Tiles b={b} />
          <div className="perf-two">
            <Alerts alerts={d.alerts} onChange={reload} />
            <Budget b={b} owner={owner} />
          </div>
          {b.notes.length > 0 && (
            <section className="panel" aria-label="Worth a look">
              <h2 className="h-icon"><Lightbulb size={18} aria-hidden /> Worth a look</h2>
              <ul className="perf-notes">{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          )}
          <Campaigns b={b} />
          {!d.crm.provider && owner && (
            <p className="muted small">Your CRM is not connected, so Puppy judges campaigns by leads only. <Link to="/performance/settings">Connect your CRM</Link> to see cost per qualified lead and per customer.</p>
          )}
          {d.crm.lastError && <p className="alert alert-warning">The CRM could not be read: {d.crm.lastError}</p>}
        </div>
      )}
    </div>
  );
}
