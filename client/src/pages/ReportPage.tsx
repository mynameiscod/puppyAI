import { VERDICTS, type AdBasis, type ReportAd, type ReportDto, type ReportIssue, type ReportStep, type Verdict } from '@puppy/shared';
import { AlertTriangle, Check, Hourglass, Settings2, TrendingDown, TrendingUp, Wrench } from 'lucide-react';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { PerfTabs } from '../components/PerfTabs';
import { errorText, http, useApi } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

const ICON: Record<Verdict, typeof Check> = { increase: TrendingUp, keep: Check, fix: Wrench, cut: TrendingDown, wait: Hourglass };
const SOURCE = { own: 'your own data', typed: 'the rates you typed', estimate: 'starting estimates' } as const;

function VerdictPill({ v }: { v: Verdict }) {
  const Icon = ICON[v];
  return <span className={`pill verdict ${v}`} title={VERDICTS[v].hint}><Icon size={14} aria-hidden /> {VERDICTS[v].label}</span>;
}

function Issue({ issue, owner }: { issue: ReportIssue; owner: boolean }) {
  const [who, setWho] = useState(issue.owner);
  const [due, setDue] = useState(issue.due ?? '');
  const [done, setDone] = useState(issue.done);
  const [msg, setMsg] = useState('');
  const save = async (next: { owner: string; due: string; done: boolean }) => {
    setMsg('');
    try { await http.put(`/performance/report/issues/${issue.key}`, { owner: next.owner, due: next.due || null, done: next.done }); setMsg('Saved.'); } catch (e) { setMsg(errorText(e)); }
  };
  return (
    <li className={`issue${done ? ' done' : ''}`}>
      <AlertTriangle size={18} aria-hidden />
      <div>
        <b>{issue.title}</b>
        <p>{issue.detail}</p>
        <p><span className="muted">Next action:</span> {issue.action}</p>
        <div className="issue-own">
          <label>Owner<input className="form-control form-control-sm" value={who} maxLength={80} disabled={!owner} placeholder={issue.role} onChange={(e) => setWho(e.target.value)} onBlur={() => who !== issue.owner && save({ owner: who, due, done })} /></label>
          <label>Due<input className="form-control form-control-sm" type="date" value={due} disabled={!owner} onChange={(e) => { setDue(e.target.value); void save({ owner: who, due: e.target.value, done }); }} /></label>
          <label className="check"><input type="checkbox" checked={done} disabled={!owner} onChange={(e) => { setDone(e.target.checked); void save({ owner: who, due, done: e.target.checked }); }} /> Done</label>
          {msg && <small className="muted" role="status">{msg}</small>}
        </div>
      </div>
    </li>
  );
}

function Campaigns({ r }: { r: ReportDto }) {
  const m = (n: number | null) => money(n, r.currency);
  const tally = (Object.keys(VERDICTS) as Verdict[]).map((v) => [v, r.campaigns.filter((c) => c.verdict === v).length] as const).filter(([, n]) => n);
  return (
    <section className="panel" aria-label="Where to put money">
      <div className="panel-head">
        <h2>Where to put money</h2>
        <span className="verdict-tally">{tally.map(([v, n]) => <span key={v}><VerdictPill v={v} /> {n}</span>)}</span>
      </div>
      {!r.campaigns.length ? <p className="muted mb-0">No campaign spent in these days.</p> : (
        <div className="scroll">
          <table className="data report-table">
            <thead><tr>
              <th scope="col">Campaign</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Ad leads</th><th scope="col" className="num">In CRM</th>
              <th scope="col" className="num">Qualified</th><th scope="col" className="num">Joined</th><th scope="col" className="num">Per qualified</th><th scope="col" className="num">Per admission</th>
            </tr></thead>
            {r.campaigns.map((c) => (
              <tbody key={c.key} className={`verdict-${c.verdict}`}>
                <tr>
                  <th scope="row"><span className="camp-name"><Logo id={c.network} name={c.network} size={16} /> {c.name}</span><small className="muted d-block">{c.account}{c.running ? '' : ' · not running'}</small></th>
                  <td className="num" data-label="Spent">{m(c.spend)}</td><td className="num" data-label="Ad leads">{count(c.platformLeads)}</td><td className="num" data-label="In CRM">{count(c.crm.leads)}</td>
                  <td className="num" data-label="Qualified">{count(c.crm.qualified)}</td><td className="num" data-label="Joined">{count(c.crm.joined)}</td><td className="num" data-label="Per qualified">{m(c.costPerQualified)}</td><td className="num" data-label="Per admission">{m(c.costPerAdmission)}</td>
                </tr>
                <tr className="advice"><td colSpan={8}>
                  <VerdictPill v={c.verdict} />
                  <span><b>{c.suggestion}</b> <span className="muted">{c.reason}</span></span>
                </td></tr>
              </tbody>
            ))}
          </table>
        </div>
      )}
      <p className="note">Advice only: Puppy changes nothing in your ad accounts. Increases are at most {r.budgetStep}% at a time{r.month.budget ? `, and never above your ${m(r.month.budget)} monthly ceiling (on pace for ${m(r.month.projected)})` : ''}.</p>
    </section>
  );
}

const PER: Record<AdBasis, { head: string; word: string; value: (a: ReportAd) => number | null }> = {
  admission: { head: 'Per admission', word: 'admission', value: (a) => a.costPerAdmission },
  demo: { head: 'Per demo', word: 'demo', value: (a) => a.costPerDemo },
  connected: { head: 'Per spoken to', word: 'lead someone spoke to', value: (a) => a.costPerConnected },
};
const SHOWN = 12;

function Ads({ r }: { r: ReportDto }) {
  const [all, setAll] = useState(false);
  const m = (n: number | null) => money(n, r.currency);
  const { rows, basis, average, withoutAd, leads, from } = r.ads;
  const per = PER[basis];
  const shown = all ? rows : rows.slice(0, SHOWN);
  const tally = (Object.keys(VERDICTS) as Verdict[]).map((v) => [v, rows.filter((a) => a.verdict === v).length] as const).filter(([, n]) => n);
  return (
    <section className="panel" aria-label="Each ad">
      <div className="panel-head">
        <h2>Each ad</h2>
        <span className="verdict-tally">{tally.map(([v, n]) => <span key={v}><VerdictPill v={v} /> {n}</span>)}</span>
      </div>
      {!rows.length ? <p className="muted mb-0">No ad spent in these days.</p> : (<>
        <p className="note mt-0 mb-3">
          Ads are compared on cost per {per.word}{average ? <>: <b>{m(average)}</b> across your ads</> : ''}. Puppy moves to demos, then admissions, once there are enough of them.{from > r.from && <> Ad-level spend starts on {shortDate(from)}, so ads count leads from that day.</>}
          {r.crmConnected && <> Stage meanings are under <Link to="/performance/settings">Performance settings</Link>.</>}
        </p>
        <div className="scroll">
          <table className="data report-table">
            <thead><tr>
              <th scope="col">Ad</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Ad leads</th><th scope="col" className="num">In CRM</th>
              <th scope="col" className="num">Spoke to</th><th scope="col" className="num">Demo</th><th scope="col" className="num">Joined</th><th scope="col" className="num">Per lead</th><th scope="col" className="num">{per.head}</th>
            </tr></thead>
            {shown.map((a) => (
              <tbody key={a.key} className={`verdict-${a.verdict}`}>
                <tr>
                  <th scope="row"><span className="camp-name"><Logo id={a.network} name={a.network} size={16} /> {a.name}</span><small className="muted d-block">{a.campaign}{a.running ? '' : ' · not running'}</small></th>
                  <td className="num" data-label="Spent">{m(a.spend)}</td><td className="num" data-label="Ad leads">{count(a.platformLeads)}</td><td className="num" data-label="In CRM">{count(a.crm.leads)}</td>
                  <td className="num" data-label="Spoke to">{count(a.crm.connected)}</td><td className="num" data-label="Demo">{count(a.crm.demo)}</td><td className="num" data-label="Joined">{count(a.crm.joined)}</td>
                  <td className="num" data-label="Per lead">{m(a.costPerLead)}</td><td className="num" data-label={per.head}>{m(per.value(a))}</td>
                </tr>
                <tr className="advice"><td colSpan={9}><VerdictPill v={a.verdict} /><span className="muted">{a.reason}</span></td></tr>
              </tbody>
            ))}
          </table>
        </div>
        {rows.length > SHOWN && <Button variant="outline-secondary" size="sm" className="mt-2" onClick={() => setAll(!all)}>{all ? `Show the top ${SHOWN}` : `Show all ${rows.length} ads`}</Button>}
      </>)}
      {withoutAd > 0 && <p className="note">{count(withoutAd)} of {count(leads)} CRM leads in these days carry no ad ID that matches an ad, so they are not in this table. Ask your CRM to keep the ad ID on every lead from ads.</p>}
      <p className="note">Spoke to counts leads at <i>Spoke to them</i> or further. A lead marked lost counts only as a lead, even if someone spoke to it first. Advice only: to give an ad more money, raise its ad set or campaign budget.</p>
    </section>
  );
}

function Step({ s }: { s: ReportStep }) {
  const at = (n: number | null) => `${Math.min(100, n ?? 0)}%`;
  return (
    <li className={s.weakest ? 'weakest' : undefined}>
      <span className="step-label">{s.label}{s.weakest && <span className="pill warn"><AlertTriangle size={13} aria-hidden /> Weakest</span>}</span>
      <span className="step-bar" role="img" aria-label={`${s.rate ?? 0}% against a target of ${s.target}%`}>
        <span className="step-fill" style={{ width: at(s.rate) }} />
        {s.target !== null && <span className="step-target" style={{ left: at(s.target) }} />}
      </span>
      <span className="step-num"><b>{s.rate === null ? '–' : `${s.rate}%`}</b> <small className="muted">{count(s.to)} of {count(s.from)} · target {s.target}%</small></span>
      {s.weakest && <p className="step-fix">{s.fix}</p>}
    </li>
  );
}

export function ReportPage({ owner }: { owner: boolean }) {
  const { data, error, reload } = useApi<{ report: ReportDto | null }>('/performance/report');
  const head = (
    <header className="page-head">
      <div><h1>Performance</h1><p className="muted">Where to put more money, where to cut, and what is happening between a lead and a paid admission.</p></div>
      {owner && <div className="controls"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
    </header>
  );
  if (!data) return <div className="page">{head}<PerfTabs /><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  const r = data.report;
  const m = (n: number | null) => money(n, r?.currency ?? 'INR');
  return (
    <div className="page">
      {head}
      <PerfTabs />
      {!r ? <div className="panel empty"><p>Connect an ad account to get the report.</p><Link className="btn btn-primary" to="/networks">Connect ad accounts</Link></div> : (
        <div className="perf">
          <p className="report-window">
            Judging leads that came in from <b>{shortDate(r.from)}</b> to <b>{shortDate(r.to)}</b>, each at least {r.lagDays} days old, and the ad spend on the same days.
            Expected rates come from {SOURCE[r.rates.source]}.{owner && <> <Link to="/performance/settings">Change</Link></>}
          </p>
          {r.issues.length > 0 && (
            <section className="panel" aria-label="Top issues">
              <h2 className="h-icon"><AlertTriangle size={18} aria-hidden /> Top {r.issues.length === 1 ? 'issue' : `${r.issues.length} issues`}</h2>
              <ul className="issues">{r.issues.map((i) => <Issue key={i.key} issue={i} owner={owner} />)}</ul>
            </section>
          )}
          <Campaigns r={r} />
          <Ads r={r} />
          <div className="report-two">
            <section className="panel" aria-label="From lead to admission">
              <h2 className="h-icon">From ad lead to admission</h2>
              {r.funnel.steps.length > 0 && <p className="note mt-0 mb-3">Measured against {r.funnel.targetSource === 'typed' ? 'the target rates you set' : 'the starting estimates'} under Performance settings.</p>}
              {r.funnel.steps.length ? <ul className="steps">{r.funnel.steps.map((s) => <Step key={s.id} s={s} />)}</ul> : <p className="muted mb-0">Connect your CRM to see where students drop off.</p>}
              {r.funnel.fees > 0 && <p className="note">Fees collected from these leads: <b>{m(r.funnel.fees)}</b>, {(r.funnel.fees / r.funnel.spend).toFixed(1)} times the ad spend.</p>}
              <p className="note">A lead marked lost counts only as a lead, even if it reached a demo first: the CRM shows only where each lead is now.</p>
            </section>
            <section className="panel" aria-label="Ad accounts">
              <h2 className="h-icon">Each ad account</h2>
              <div className="scroll">
                <table className="data">
                  <thead><tr><th scope="col">Account</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Per lead</th><th scope="col" className="num">Qualified</th><th scope="col" className="num">Joined</th><th scope="col" className="num">Per admission</th></tr></thead>
                  <tbody>{r.accounts.map((a) => (
                    <tr key={a.id}><th scope="row"><span className="camp-name"><Logo id={a.network} name={a.network} size={16} /> {a.name}</span></th><td className="num">{m(a.spend)}</td><td className="num">{m(a.costPerLead)}</td><td className="num">{count(a.qualified)}</td><td className="num">{count(a.joined)}</td><td className="num">{m(a.costPerAdmission)}</td></tr>
                  ))}</tbody>
                  {r.accounts.length > 1 && <tfoot><tr><th scope="row">All accounts</th><td className="num">{m(r.funnel.spend)}</td><td className="num">{m(r.funnel.platformLeads ? r.funnel.spend / r.funnel.platformLeads : null)}</td><td className="num">{count(r.accounts.reduce((t, a) => t + a.qualified, 0))}</td><td className="num">{count(r.accounts.reduce((t, a) => t + a.joined, 0))}</td><td className="num">{m(r.accounts.reduce((t, a) => t + a.joined, 0) ? r.funnel.spend / r.accounts.reduce((t, a) => t + a.joined, 0) : null)}</td></tr></tfoot>}
                </table>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
