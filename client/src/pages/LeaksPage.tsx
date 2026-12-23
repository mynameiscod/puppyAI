import { SPEED_LABELS, type LeakGroup, type LeaksDto, type LeakStep } from '@puppy/shared';
import { AlertTriangle, Clock, Settings2 } from 'lucide-react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { PerfTabs } from '../components/PerfTabs';
import { useApi } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
const pctText = (n: number | null) => (n === null ? '–' : `${n}%`);
/** Minutes as a person says them: "4 minutes", "3.5 hours", "2 days". */
export function waitText(m: number | null): string {
  if (m === null) return '–';
  if (m < 60) return `${Math.round(m)} minute${Math.round(m) === 1 ? '' : 's'}`;
  if (m < 1440) { const h = Math.round(m / 6) / 10; return `${h} hour${h === 1 ? '' : 's'}`; }
  const d = Math.round(m / 144) / 10;
  return `${d} day${d === 1 ? '' : 's'}`;
}

/** What each weak step most often means, in a founder's words. A hint where to look, not a verdict. */
const MEANING: Record<LeakStep['id'], string> = {
  spoke: 'Most leads are never properly spoken to. Look at how fast and how often they are called, and whether the numbers are real.',
  demo: 'People talk to your team but do not book a demo. This is the pitch on the first call: what is said, which questions are not answered, and whether a demo date is offered.',
  joined: 'People see the demo but do not take a seat. Look at the demo itself, the fee talk after it, and the follow-up.',
};

function Groups({ rows, first, extra }: { rows: LeakGroup[]; first: string; extra?: { head: string; cell: (r: LeakGroup) => string } }) {
  return (
    <div className="scroll">
      <table className="data">
        <thead><tr>
          <th scope="col">{first}</th><th scope="col" className="num">Leads</th><th scope="col" className="num">Spoke to</th><th scope="col" className="num">Demo</th>
          <th scope="col" className="num">Seat or paid</th><th scope="col" className="num">Lead to seat</th>{extra && <th scope="col" className="num">{extra.head}</th>}
        </tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.name}>
            <th scope="row">{r.name}</th><td className="num">{count(r.leads)}</td><td className="num">{count(r.spoke)}</td><td className="num">{count(r.demo)}</td>
            <td className="num">{count(r.joined)}</td><td className="num">{pctText(rate(r.joined, r.leads))}</td>{extra && <td className="num">{extra.cell(r)}</td>}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Speed({ l, owner }: { l: LeaksDto; owner: boolean }) {
  const s = l.speed;
  if (!s) return (
    <section className="panel" aria-label="Speed to first call">
      <h2 className="h-icon"><Clock size={18} aria-hidden /> How fast leads are called</h2>
      <p className="mb-0">Puppy does not get first call times from your CRM yet.{owner ? <> Under <Link to="/performance/settings">Settings and CRM</Link>, pick the field for <b>First call time</b>.</> : ' Ask the owner to add it under Settings and CRM.'}</p>
    </section>
  );
  const fast = s.buckets.find((b) => b.id === 'under5')!, slow = s.buckets.filter((b) => b.id !== 'under5' && b.id !== 'never');
  const slowLeads = slow.reduce((t, b) => t + b.leads, 0), slowJoined = slow.reduce((t, b) => t + b.joined, 0);
  const fastRate = rate(fast.joined, fast.leads), slowRate = rate(slowJoined, slowLeads);
  return (
    <section className="panel" aria-label="Speed to first call">
      <h2 className="h-icon"><Clock size={18} aria-hidden /> How fast leads are called</h2>
      <p>In the last 30 days the first call came after <b>{waitText(s.median)}</b> for a typical lead, and <b>{pctText(s.under5)}</b> of leads were called within 5 minutes.</p>
      {/* Only with enough leads on both sides: a handful of fast calls says nothing. */}
      {fast.leads >= 30 && slowLeads >= 30 && fast.joined + slowJoined >= 10 && fastRate !== null && slowRate !== null && (
        <p>Leads called within 5 minutes took a seat <b>{fastRate}%</b> of the time, against <b>{slowRate}%</b> for leads called later.</p>
      )}
      <div className="scroll">
        <table className="data">
          <thead><tr><th scope="col">First call</th><th scope="col" className="num">Leads</th><th scope="col" className="num">Spoke to</th><th scope="col" className="num">Seat or paid</th><th scope="col" className="num">Lead to seat</th></tr></thead>
          <tbody>{s.buckets.filter((b) => b.leads).map((b) => (
            <tr key={b.id}><th scope="row">{SPEED_LABELS[b.id]}</th><td className="num">{count(b.leads)}</td><td className="num">{count(b.spoke)}</td><td className="num">{count(b.joined)}</td><td className="num">{pctText(rate(b.joined, b.leads))}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

export function LeaksPage({ owner }: { owner: boolean }) {
  const { data, error, reload } = useApi<{ leaks: LeaksDto | null }>('/performance/leaks');
  const head = (
    <header className="page-head">
      <div><h1>Performance</h1><p className="muted">Where students are lost between the ad and the fee, with the numbers to prove it.</p></div>
      {owner && <div className="controls"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
    </header>
  );
  if (!data) return <div className="page">{head}<PerfTabs /><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  const l = data.leaks;
  if (!l) return (
    <div className="page">{head}<PerfTabs />
      <div className="panel empty"><p>Connect your CRM so Puppy can follow each lead to the fee.</p>{owner && <Link className="btn btn-primary" to="/performance/settings">Connect your CRM</Link>}</div>
    </div>
  );
  const m = (n: number | null) => money(n, l.currency);
  const j = l.journey;
  const weak = l.steps.find((s) => s.weakest);
  const oneIn = j.joined ? Math.round(j.leads / j.joined) : null;
  return (
    <div className="page">
      {head}
      <PerfTabs />
      <div className="perf">
        <section className="report-sum" aria-label="Summary">
          <p className="muted mb-1">Every lead in your CRM from {shortDate(l.from)} to {shortDate(l.to)}, from ads and from everywhere else. Newer leads are left out: they need {l.lagDays} days to show whether they join.</p>
          <p className="lead-line">
            {j.leads ? <>Out of <b>{count(j.leads)}</b> leads, <b>{count(j.joined)}</b> reserved a seat or paid{oneIn ? <>: about <b>1 in {count(oneIn)}</b></> : ''}.</> : 'No leads in these days.'}
            {l.money.perJoined !== null && <> Ads cost about <b>{m(l.money.perJoined)}</b> for each student they brought.</>}
          </p>
          <ol className="dropoff">
            {([['Leads', j.leads], ['Spoke to them', j.spoke], ['Booked a demo', j.demo], ['Seat or paid', j.joined]] as const).map(([label, n], i) => (
              <li key={label}><b>{count(n)}</b><span>{label}</span>{i > 0 && <small className="muted">{pctText(rate(n, j.leads))} of leads</small>}</li>
            ))}
          </ol>
          <p className="note mt-0">{count(j.notReached)} leads were never reached, and {count(j.lost)} are marked lost.</p>
        </section>

        {weak && (
          <section className="panel leak-main" aria-label="Biggest leak">
            <h2 className="h-icon"><AlertTriangle size={18} aria-hidden /> Biggest leak: {weak.label.toLowerCase()}</h2>
            <p>Only <b>{pctText(weak.rate)}</b> made it through this step: <b>{count(weak.from - weak.to)}</b> of {count(weak.from)} people stopped here.{weak.money ? <> About <b>{m(weak.money)}</b> of ad money went on ad leads that stopped at this step.</> : ''}</p>
            <p className="mb-0">{MEANING[weak.id]}</p>
          </section>
        )}

        <section className="panel" aria-label="Each step">
          <h2>Where the money goes</h2>
          <ul className="leak-steps">
            {l.steps.map((s) => (
              <li key={s.id} className={s.weakest ? 'weak' : ''}>
                <span>{s.label}</span>
                <b>{pctText(s.rate)}</b>
                <small className="muted">{count(s.from - s.to)} stopped{s.money ? ` · ${m(s.money)} of ad money` : ''}</small>
              </li>
            ))}
          </ul>
          {l.money.perLead !== null && <p className="note">{m(l.money.spend)} of ads brought {count(l.money.paidLeads)} leads that Puppy can tie to an ad, about {m(l.money.perLead)} each. Each step's money is the leads that stopped there times that.</p>}
          <p className="note">A lead marked lost counts as not spoken to, even if it reached a demo first: the CRM shows only where each lead is now.</p>
        </section>

        <Speed l={l} owner={owner} />

        <section className="panel" aria-label="Why leads are lost">
          <h2>Why leads are lost</h2>
          {l.lostReasons ? (<>
            <ul className="leak-reasons">{l.lostReasons.reasons.map((r) => <li key={r.name}><b>{count(r.leads)}</b> {r.name}</li>)}</ul>
            {l.lostReasons.without > 0 && <p className="note">{count(l.lostReasons.without)} lost leads have no reason written.</p>}
          </>) : (
            <p className="mb-0">Your CRM does not say why a lead was lost, so the biggest group, <b>{count(j.lost)} leads</b>, has no explanation. Ask your counsellors to pick a reason each time (fee too high, wants a job guarantee, wrong course, not eligible, joined elsewhere, no response, parents said no, timing){owner ? <>, then pick the field for <b>Lost reason</b> under <Link to="/performance/settings">Settings and CRM</Link></> : ''}.</p>
          )}
        </section>

        <details className="all-numbers">
          <summary>See each source, campaign and counsellor</summary>
          <section className="panel" aria-label="Each source">
            <h2>Each source</h2>
            <p className="note mt-0">Sources as your CRM names them. Marked "ad" when Puppy can tie the leads to your ad campaigns.</p>
            <Groups rows={l.sources.map((s) => ({ ...s, name: s.paid ? `${s.name} (ad)` : s.name }))} first="Source" />
          </section>
          {l.campaigns && (
            <section className="panel" aria-label="Each campaign">
              <h2>Each campaign</h2>
              <p className="note mt-0">Campaign names as your CRM keeps them. Leads with no campaign, like walk-ins, are left out.</p>
              <Groups rows={l.campaigns.map((s) => ({ ...s, name: s.paid ? `${s.name} (ad)` : s.name }))} first="Campaign" />
            </section>
          )}
          <section className="panel" aria-label="Each counsellor">
            <h2>Each counsellor</h2>
            {l.counselors ? (
              <Groups rows={l.counselors} first="Counsellor" extra={{ head: 'Typical first call', cell: (r) => waitText((r as LeakGroup & { median: number | null }).median) }} />
            ) : <p className="mb-0">Puppy does not get who handles each lead yet.{owner ? <> Under <Link to="/performance/settings">Settings and CRM</Link>, pick the field for <b>Counsellor</b>.</> : ''}</p>}
          </section>
        </details>
      </div>
    </div>
  );
}
