import { CALL_CHECKS, CALL_OUTCOMES, GOOD_OUTCOMES, OBJECTIONS, type CallCheck, type CallOutcome, type CallsDto, type Objection } from '@puppy/shared';
import { AlertTriangle, Headphones, Settings2, UserRound } from 'lucide-react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { PerfTabs } from '../components/PerfTabs';
import { useApi } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);
const objectionLabel = (id: Objection) => OBJECTIONS.find((o) => o.id === id)!.label;
const outcomeLabel = (id: CallOutcome) => CALL_OUTCOMES.find((o) => o.id === id)?.label ?? id;
const checkLabel = (id: CallCheck) => CALL_CHECKS.find((c) => c.id === id)!.label;
/** "Offered a demo date" reads as "offering a demo date" after "Work on". */
const doing = (id: CallCheck) => ({
  background: 'asking about the student\'s background', course: 'explaining the course clearly', placement: 'explaining placement support honestly',
  fee: 'answering the fee question clearly', objection: 'answering each worry', demo: 'offering a demo date', nextStep: 'agreeing a next step', language: 'speaking the student\'s language',
}[id]);
const minutesText = (s: number | null) => (s === null ? '' : s < 60 ? `${s} sec` : `${Math.round(s / 60)} min`);
const when = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(iso));

/** What each worry asks the owner to look at. */
const WORRY_MEANING: Partial<Record<Objection, string>> = {
  fee: 'Give counsellors a clear answer on fees: instalments, what the fee includes, and why it is worth it.',
  placement: 'Give counsellors honest placement facts to share: past students placed, companies, and what support is given. Never promise a job.',
  timing: 'Check that batch dates and timings suit students, and that counsellors know the next start dates.',
  location: 'Say clearly how to reach you, or offer the online option if there is one.',
  mode: 'Explain clearly how online and classroom learning work, and which suits whom.',
  course: 'Help counsellors explain who the course is for and what students learn, in simple words.',
  eligibility: 'Many leads may not fit the course. See Leaks for which ads bring them.',
  trust: 'Share proof: student reviews, a campus visit, or a free demo class.',
  family: 'Offer to talk to the parents too, or invite them to the demo.',
  competitor: 'Know how you compare with the other institutes students mention.',
};

function NotReady({ d, owner }: { d: CallsDto; owner: boolean }) {
  return (
    <section className="panel" aria-label="Set up call analysis">
      <h2 className="h-icon"><Headphones size={18} aria-hidden /> Learn from your counsellors' calls</h2>
      <p>Puppy can listen to the calls your counsellors record. It finds what makes students hesitate, how each call ended, and one thing each counsellor can do better. It keeps only what it found: never the recording or the words said.</p>
      <ol className="mb-0">
        {!d.setup.connected && <li>Your CRM needs to share a list of calls, each with its transcript or a link to its recording. Ask your CRM provider for it{owner ? <>, then add it under <Link to="/performance/settings">Settings and CRM</Link></> : ', and ask the owner to add it under Settings and CRM'}.</li>}
        {!d.setup.speechReady && <li>If your CRM gives recordings without transcripts, the person who runs Puppy adds a Sarvam key on the Setup page. Sarvam turns Telugu and English speech into text.</li>}
        {!d.setup.aiReady && <li>The person who runs Puppy adds an Anthropic key on the Setup page, so Claude can review the calls.</li>}
      </ol>
    </section>
  );
}

export function CallsPage({ owner }: { owner: boolean }) {
  const { data: d, error, reload } = useApi<CallsDto>('/calls');
  const head = (
    <header className="page-head">
      <div><h1>Performance</h1><p className="muted">What happens on your counsellors' calls, from their recordings.</p></div>
      {owner && <div className="controls"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
    </header>
  );
  if (!d) return <div className="page">{head}<PerfTabs /><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  // Sarvam is needed only for calls without a transcript, so the page works without it.
  const ready = d.setup.connected && d.setup.aiReady;
  if (!ready || !d.calls) return (
    <div className="page">{head}<PerfTabs />
      {!ready ? <NotReady d={d} owner={owner} /> : (
        <div className="panel empty"><p>{d.waiting ? `Puppy is reviewing ${d.waiting === 1 ? '1 recorded call' : `${count(d.waiting)} recorded calls`}. The first results show here within an hour.` : 'No recorded calls yet. Calls show here once counsellors upload their recordings to the CRM.'}</p></div>
      )}
    </div>
  );

  const talked = d.counselors.reduce((t, c) => t + c.calls, 0);
  const good = d.outcomes.filter((o) => GOOD_OUTCOMES.includes(o.id)).reduce((t, o) => t + o.calls, 0);
  const worry = d.objections[0];
  const weak = d.checks.filter((c) => c.needed >= 5).sort((a, b) => a.yes / a.needed - b.yes / b.needed)[0];
  return (
    <div className="page">
      {head}
      <PerfTabs />
      <div className="perf">
        <section className="report-sum" aria-label="Summary">
          <p className="muted mb-1">Calls from {shortDate(d.from)} to {shortDate(d.to)}.</p>
          <p className="lead-line">Puppy reviewed <b>{count(d.calls)}</b> calls ({count(d.minutes)} minutes). In <b>{count(talked)}</b> of them the counsellor really spoke to someone, and <b>{pct(good, talked)}%</b> of those ended with a demo booked, a visit agreed or a student joining.</p>
          {d.waiting > 0 && <p className="note mt-1">{d.waiting === 1 ? '1 more call is' : `${count(d.waiting)} more calls are`} being reviewed.</p>}
        </section>

        {worry && (
          <section className="panel leak-main" aria-label="The most common worry">
            <h2 className="h-icon"><AlertTriangle size={18} aria-hidden /> The most common worry: {objectionLabel(worry.id).toLowerCase()}</h2>
            <p>It came up in <b>{pct(worry.calls, talked)}%</b> of calls, and the counsellor answered it well in <b>{pct(worry.handled, worry.calls)}%</b> of those.</p>
            {WORRY_MEANING[worry.id] && <p className="mb-0">{WORRY_MEANING[worry.id]}</p>}
          </section>
        )}

        {weak && weak.yes / weak.needed < 0.7 && (
          <section className="panel" aria-label="The habit to fix first">
            <h2>The habit to fix first</h2>
            <p className="mb-0">Counsellors were <b>{doing(weak.id)}</b> in only <b>{pct(weak.yes, weak.needed)}%</b> of the calls that needed it.</p>
          </section>
        )}

        <section className="panel" aria-label="What makes students hesitate">
          <h2>What makes students hesitate</h2>
          <ul className="leak-steps">
            {d.objections.slice(0, 8).map((o) => (
              <li key={o.id} className={o.id === worry?.id ? 'weak' : ''}>
                <span>{objectionLabel(o.id)}</span>
                <b>{pct(o.calls, talked)}%</b>
                <small className="muted">{count(o.calls)} calls · answered well in {pct(o.handled, o.calls)}%</small>
              </li>
            ))}
          </ul>
          {!d.objections.length && <p className="mb-0">No worries were raised in these calls.</p>}
        </section>

        <section className="panel" aria-label="How calls ended">
          <h2>How calls ended</h2>
          <ul className="leak-steps">
            {d.outcomes.map((o) => (
              <li key={o.id}><span>{outcomeLabel(o.id)}</span><b>{count(o.calls)}</b><small className="muted">{pct(o.calls, d.calls)}% of calls</small></li>
            ))}
          </ul>
        </section>

        <section className="panel" aria-label="Each counsellor">
          <h2 className="h-icon"><UserRound size={18} aria-hidden /> Each counsellor</h2>
          <ul className="coach-list">
            {d.counselors.map((c) => (
              <li key={c.name}>
                <p className="mb-1"><b>{c.name}</b>: {count(c.calls)} calls, a score of <b>{c.score}</b> out of 10, and {count(c.good)} ended in a demo, a visit or a student joining.</p>
                {c.weakest && <p className="mb-1">Work on {doing(c.weakest)}.</p>}
                {c.tip && <p className="muted mb-0">Latest tip: {c.tip}</p>}
              </li>
            ))}
          </ul>
          <p className="note">The score is Claude's view of the counsellor's part: listening, clear and honest answers, and moving to a next step. Use it to coach, not to judge one call.</p>
        </section>

        <details className="all-numbers">
          <summary>See the call checklist and each call</summary>
          <section className="panel" aria-label="Call checklist">
            <h2>Call checklist</h2>
            <div className="scroll">
              <table className="data">
                <thead><tr><th scope="col">What a good call does</th><th scope="col" className="num">Done</th><th scope="col" className="num">Calls that needed it</th></tr></thead>
                <tbody>{d.checks.filter((c) => c.needed).map((c) => <tr key={c.id}><th scope="row">{checkLabel(c.id)}</th><td className="num">{pct(c.yes, c.needed)}%</td><td className="num">{count(c.needed)}</td></tr>)}</tbody>
              </table>
            </div>
          </section>
          <section className="panel" aria-label="Latest calls">
            <h2>Latest calls</h2>
            <div className="scroll">
              <table className="data">
                <thead><tr><th scope="col">When</th><th scope="col">Counsellor</th><th scope="col">Ended</th><th scope="col" className="num">Score</th><th scope="col">What happened</th></tr></thead>
                <tbody>{d.recent.map((r, i) => (
                  <tr key={i}>
                    <td>{when(r.at)}<br /><small className="muted">{minutesText(r.seconds)}</small></td>
                    <td>{r.counselor}</td><td>{outcomeLabel(r.outcome)}</td><td className="num">{r.score}</td>
                    <td>{r.summary}{r.objections.length > 0 && <><br /><small className="muted">Worries: {r.objections.map((o) => `${objectionLabel(o.id).toLowerCase()}${o.handled ? '' : ' (not answered well)'}`).join(', ')}</small></>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
        </details>
        <p className="note">These reviews cost about {money(d.cost, 'INR')}.{d.failed ? ` ${d.failed === 1 ? '1 call' : `${count(d.failed)} calls`} could not be reviewed.` : ''} Puppy keeps only what is shown here: the recordings and the words said are not stored.</p>
      </div>
    </div>
  );
}
