import { VERDICTS, type AdBasis, type LiveNetwork, type ReportAd, type ReportDto, type ReportIssue, type ReportStep, type Verdict } from '@puppy/shared';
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
        <p>{issue.action}</p>
        <div className="issue-own">
          <label className="check"><input type="checkbox" checked={done} disabled={!owner} onChange={(e) => { setDone(e.target.checked); void save({ owner: who, due, done: e.target.checked }); }} /> Done</label>
          <details>
            <summary>{who ? `Owner: ${who}` : 'Give it an owner'}{due ? ` · due ${shortDate(due)}` : ''}</summary>
            <p className="muted small">{issue.detail}</p>
            <label>Owner<input className="form-control form-control-sm" value={who} maxLength={80} disabled={!owner} placeholder={issue.role} onChange={(e) => setWho(e.target.value)} onBlur={() => who !== issue.owner && save({ owner: who, due, done })} /></label>
            <label>Due<input className="form-control form-control-sm" type="date" value={due} disabled={!owner} onChange={(e) => { setDue(e.target.value); void save({ owner: who, due: e.target.value, done }); }} /></label>
          </details>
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

/** One ad or campaign in a plain list: a name, where it runs, and one sentence a founder can act on. */
interface Item { key: string; name: string; sub: string; network: LiveNetwork; running: boolean; text: string }
const PERSON: Record<AdBasis, string> = { admission: 'student who joined', demo: 'demo booked', connected: 'person your team spoke to' };
const GROUPS: { v: Verdict; title: string; hint: (step: number) => string; icon: typeof Check }[] = [
  { v: 'increase', title: 'Put more money in', hint: (st) => `These bring people in cheaper than your average. Raise their budget by up to ${st}% a week.`, icon: TrendingUp },
  { v: 'cut', title: 'Reduce or stop', hint: () => 'These cost far more than your average. Lower their budget or pause them.', icon: TrendingDown },
  { v: 'fix', title: 'Fix first', hint: () => 'Something is wrong before the money question. Fix it, then judge again.', icon: Wrench },
  { v: 'keep', title: 'Keep as they are', hint: () => 'Close to your average. No change needed.', icon: Check },
];

function itemsOf(r: ReportDto): { list: Item[]; verdict: Map<string, Verdict>; byAd: boolean } {
  const m = (n: number | null) => money(n, r.currency);
  const { rows, basis, average } = r.ads;
  if (rows.some((a) => a.verdict !== 'wait')) {
    const who = PERSON[basis];
    const text = (a: ReportAd): string => {
      const cost = basis === 'admission' ? a.costPerAdmission : basis === 'demo' ? a.costPerDemo : a.costPerConnected;
      if (a.why === 'leak') return `${count(a.platformLeads)} people filled in its form, but only ${count(a.crm.leads)} reached your CRM. Check where its leads go.`;
      if (a.why === 'none') return `${m(a.spend)} spent and no ${who} yet.`;
      if (a.why === 'few') return `Only ${count(a.crm.leads)} lead${a.crm.leads === 1 ? '' : 's'} in your CRM so far.`;
      const times = cost && average ? cost / average : 1;
      const compare = times < 0.75 ? `about ${times < 0.4 ? 'a third' : 'half'} your average of ${m(average)}` : times > 1.4 ? `about ${Math.round(times * 10) / 10} times your average of ${m(average)}` : `your average is ${m(average)}`;
      return `${m(cost)} for each ${who}: ${compare}.`;
    };
    return { list: rows.map((a) => ({ key: a.key, name: a.name, sub: a.campaign, network: a.network, running: a.running, text: text(a) })), verdict: new Map(rows.map((a) => [a.key, a.verdict])), byAd: true };
  }
  // No ad-level calls yet: fall back to campaigns.
  return { list: r.campaigns.map((c) => ({ key: c.key, name: c.name, sub: c.account, network: c.network, running: c.running, text: c.suggestion })), verdict: new Map(r.campaigns.map((c) => [c.key, c.verdict])), byAd: false };
}

function ItemRow({ i }: { i: Item }) {
  return (
    <li>
      <span className="camp-name"><Logo id={i.network} name={i.network} size={16} /> <b>{i.name}</b>{!i.running && <span className="pill">Paused</span>}</span>
      {i.sub && <small className="muted d-block">{i.sub}</small>}
      <p>{i.text}</p>
    </li>
  );
}

function Actions({ r }: { r: ReportDto }) {
  const [early, setEarly] = useState(false);
  const { list, verdict, byAd } = itemsOf(r);
  const of = (v: Verdict) => list.filter((i) => verdict.get(i.key) === v);
  const waiting = of('wait');
  return (
    <section className="panel" aria-label="What to do">
      <h2>What to do with your ad money</h2>
      <p className="muted small mt-1">{byAd ? 'Each ad' : 'Each campaign'} compared with your others. Puppy only advises: nothing changes in your ad accounts.</p>
      <div className="action-groups">
        {GROUPS.map(({ v, title, hint, icon: Icon }) => {
          const items = of(v);
          if (!items.length) return null;
          return (
            <div key={v} className={`action-group ${v}`}>
              <h3><Icon size={18} aria-hidden /> {title} <span className="muted">({items.length})</span></h3>
              <p className="muted small">{hint(r.budgetStep)}</p>
              <ul>{items.map((i) => <ItemRow key={i.key} i={i} />)}</ul>
            </div>
          );
        })}
        {!list.some((i) => verdict.get(i.key) !== 'wait') && <p className="mb-0">{r.crmConnected ? 'Too early to say for every ad: leads need a few more weeks in your CRM.' : <>Connect your CRM so Puppy can see which ads bring people who join. <Link to="/performance/settings">Connect it</Link></>}</p>}
      </div>
      {waiting.length > 0 && (
        <div className="action-group wait">
          <Button variant="link" className="p-0" aria-expanded={early} onClick={() => setEarly(!early)}><Hourglass size={16} aria-hidden /> Too early to say: {waiting.length} {byAd ? 'ad' : 'campaign'}{waiting.length === 1 ? '' : 's'} {early ? '(hide)' : '(show)'}</Button>
          {early && <ul>{waiting.map((i) => <ItemRow key={i.key} i={i} />)}</ul>}
        </div>
      )}
    </section>
  );
}

function DropOff({ r }: { r: ReportDto }) {
  const t = r.campaigns.reduce((a, c) => ({ leads: a.leads + c.crm.leads, spoke: a.spoke + c.crm.connected, demo: a.demo + c.crm.demoBooked, joined: a.joined + c.crm.joined }), { leads: 0, spoke: 0, demo: 0, joined: 0 });
  const stages: [string, number][] = [['Leads in your CRM', t.leads], ['Your team spoke to', t.spoke], ['Booked a demo', t.demo], ['Joined', t.joined]];
  const drops = stages.slice(1).map(([label, n], i) => ({ label, from: stages[i]![0], lost: stages[i]![1] - n, rate: stages[i]![1] ? n / stages[i]![1] : 1 }));
  const worst = drops.filter((d) => stages.find(([l]) => l === d.from)![1] >= 10).sort((a, b) => a.rate - b.rate)[0];
  const words: Record<string, string> = {
    'Your team spoke to': 'most leads are never spoken to. Call new leads within the hour, and try again at different times.',
    'Booked a demo': 'people your team speaks to rarely book a demo. Offer two fixed demo times on the first call.',
    Joined: 'people who book a demo rarely join. Review the demo and ask those who did not join why.',
  };
  const intake = r.funnel.steps.find((s) => s.id === 'intake');
  if (!r.crmConnected || !t.leads) return null;
  return (
    <section className="panel" aria-label="Where people drop off">
      <h2>Where people drop off</h2>
      <ol className="dropoff">
        {stages.map(([label, n], i) => (
          <li key={label}><b>{count(n)}</b><span>{label}</span>{i > 0 && <small className="muted">{t.leads ? `${Math.round((n / t.leads) * 1000) / 10}% of leads` : ''}</small>}</li>
        ))}
      </ol>
      {intake && intake.rate !== null && intake.rate < 70 && <p><b>Leads go missing:</b> only {count(intake.to)} of the {count(intake.from)} people who filled in your ad forms reached your CRM. Check that every ad form sends its leads to the CRM.</p>}
      {worst && <p className="mb-0"><b>Biggest drop:</b> {words[worst.label]}</p>}
    </section>
  );
}

/** Money calls and drop-off are shown above; these are the other things worth a founder's time. */
function Todo({ r, owner }: { r: ReportDto; owner: boolean }) {
  const issues = r.issues.filter((i) => i.key !== 'cut' && !i.key.startsWith('step:'));
  if (!issues.length) return null;
  return (
    <section className="panel" aria-label="Also worth fixing">
      <h2 className="h-icon"><AlertTriangle size={18} aria-hidden /> Also worth fixing</h2>
      <ul className="issues">{issues.map((i) => <Issue key={i.key} issue={i} owner={owner} />)}</ul>
    </section>
  );
}

export function ReportPage({ owner }: { owner: boolean }) {
  const { data, error, reload } = useApi<{ report: ReportDto | null }>('/performance/report');
  const head = (
    <header className="page-head">
      <div><h1>Performance</h1><p className="muted">Which ads to give more money, and which to cut.</p></div>
      {owner && <div className="controls"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
    </header>
  );
  if (!data) return <div className="page">{head}<PerfTabs /><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  const r = data.report;
  const m = (n: number | null) => money(n, r?.currency ?? 'INR');
  const t = r?.campaigns.reduce((a, c) => ({ spoke: a.spoke + c.crm.connected, demo: a.demo + c.crm.demoBooked, joined: a.joined + c.crm.joined }), { spoke: 0, demo: 0, joined: 0 });
  return (
    <div className="page">
      {head}
      <PerfTabs />
      {!r ? <div className="panel empty"><p>Connect an ad account to get the report.</p><Link className="btn btn-primary" to="/networks">Connect ad accounts</Link></div> : (
        <div className="perf">
          <section className="report-sum" aria-label="Summary">
            <p className="muted mb-1">Leads from {shortDate(r.from)} to {shortDate(r.to)}. Newer leads are left out: they need {r.lagDays} days to show whether they join.</p>
            <dl>
              <div><dt>Spent</dt><dd>{m(r.funnel.spend)}</dd></div>
              <div><dt>Leads</dt><dd>{count(r.funnel.platformLeads)}</dd></div>
              {r.crmConnected && t && <>
                <div><dt>Spoken to</dt><dd>{count(t.spoke)}</dd></div>
                <div><dt>Demos</dt><dd>{count(t.demo)}</dd></div>
                <div><dt>Joined</dt><dd>{count(t.joined)}</dd></div>
              </>}
            </dl>
          </section>
          <Actions r={r} />
          <DropOff r={r} />
          <Todo r={r} owner={owner} />
          <details className="all-numbers">
            <summary>See all numbers</summary>
            <p className="report-window">
              Expected rates come from {SOURCE[r.rates.source]}.{owner && <> <Link to="/performance/settings">Change</Link></>}
            </p>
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
          </details>
        </div>
      )}
    </div>
  );
}
