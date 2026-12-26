import {
  computePlan, PACE, planAddDays, planMoney, type PlanActual, type PlanChannel, type PlanContext, type PlanDto, type PlanInput, type PlanMode, type PlanResult, type RateSource,
} from '@puppy/shared';
import { AlertTriangle, CalendarDays, Check, CircleDashed, Lightbulb, Megaphone, Pencil, Plus, Printer, Rocket, Save, Settings2, Trash2, Users, Wallet } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link, useNavigate } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { PerfTabs } from '../components/PerfTabs';
import { errorText, http, useApi } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

type Data = { plans: PlanDto[]; context: PlanContext };
const NET: Record<PlanChannel, string> = { meta: 'Meta (Facebook and Instagram)', google: 'Google Search' };
const MODES: [PlanMode, string][] = [['online', 'Online'], ['offline', 'In the classroom'], ['hybrid', 'Both']];
const LANGS = [['en', 'English'], ['te', 'Telugu'], ['hi', 'Hindi'], ['mixed', 'Mixed (Telugu and English)']] as const;
const RATE_SOURCES: { id: RateSource; label: string }[] = [
  { id: 'own', label: 'Your own data' }, { id: 'typed', label: 'The rates you typed in settings' }, { id: 'estimate', label: 'Starting estimates' },
];
const CPL_FROM = { own: 'your accounts, last 90 days', typed: 'the cost you typed', estimate: 'the playbook example' } as const;
const fullDate = (d: string) => new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

/** The form keeps what was typed as text, so a half-typed number does not jump. */
type Form = Omit<PlanInput, 'seats' | 'maxBudget' | 'cplOverride' | 'product'> & {
  seats: string; maxBudget: string; cplOverride: string;
  product: { name: string; fee: string; deliveryCost: string; otherCost: string; profitWanted: string };
};
const blankProduct = { name: '', fee: '', deliveryCost: '', otherCost: '', profitWanted: '' };
const text = (n: number | null) => (n === null ? '' : String(n));
const toForm = (i: PlanInput): Form => ({
  ...i, campaigns: i.campaigns ?? [], seats: String(i.seats), maxBudget: text(i.maxBudget), cplOverride: text(i.cplOverride),
  product: i.productId ? blankProduct : { name: i.product.name, fee: String(i.product.fee), deliveryCost: String(i.product.deliveryCost), otherCost: String(i.product.otherCost), profitWanted: String(i.product.profitWanted) },
});
const num = (s: string) => (s.trim() === '' ? null : Number(s));
function toInput(f: Form): PlanInput {
  const n = (s: string) => Math.max(0, num(s) ?? 0) || 0;
  const pos = (s: string) => { const v = num(s); return v !== null && v > 0 ? v : null; };
  return {
    ...f, name: f.name.trim(), city: f.city.trim(), seats: Math.round(n(f.seats)), maxBudget: pos(f.maxBudget), cplOverride: pos(f.cplOverride),
    product: f.productId ? { name: '', fee: 0, deliveryCost: 0, otherCost: 0, profitWanted: 0 } : { name: f.product.name.trim(), fee: n(f.product.fee), deliveryCost: n(f.product.deliveryCost), otherCost: n(f.product.otherCost), profitWanted: n(f.product.profitWanted) },
  };
}
function fresh(ctx: PlanContext): Form {
  const connected = ctx.channels.filter((c) => c.connected).map((c) => c.network);
  return {
    name: '', productId: ctx.products[0]?.id ?? null, product: blankProduct, campaigns: ctx.products[0]?.campaigns ?? [],
    startDate: planAddDays(ctx.today, 35), startTime: '10:00', seats: '30', mode: 'online', city: '', language: 'en',
    channels: connected.length ? connected : ['meta'], maxBudget: '', rateSource: ctx.planning.rateSource, cplOverride: '',
  };
}
/** What stops a plan being worked out, in words. */
function problem(i: PlanInput, ctx: PlanContext) {
  if (!i.startDate || i.startDate <= ctx.today) return 'Pick a start date after today.';
  if (!(i.seats >= 1 && i.seats <= 5000)) return 'Seats must be between 1 and 5,000.';
  if (!i.channels.length) return 'Pick at least one channel.';
  return null;
}

function Tiles({ r, m }: { r: PlanResult; m: (n: number | null) => string }) {
  return (
    <dl className="kpi-grid plan-tiles">
      <div className="kpi"><dt><Megaphone size={16} aria-hidden /> Leads needed</dt><dd>{count(r.funnel.withMargin)}</dd><small className="muted">about {count(r.timeline.leadsPerDay)} a day, 1 admission in {r.oneIn}</small></div>
      <div className="kpi"><dt><Wallet size={16} aria-hidden /> Ad budget</dt><dd>{m(r.budget.total)}</dd><small className="muted">about {m(r.budget.daily)} a day, {m(r.budget.perAdmission)} per admission</small></div>
      <div className="kpi"><dt><Lightbulb size={16} aria-hidden /> Ads to make</dt><dd>{count(r.ads.total)}</dd><small className="muted">{r.ads.angles} messages, new ones every {r.ads.refreshDays} days</small></div>
      <div className="kpi"><dt><Users size={16} aria-hidden /> Counselors</dt><dd>{count(r.counselors.needed)}</dd><small className="muted">about {count(r.counselors.callsPerDay)} calls a day</small></div>
    </dl>
  );
}

function Result({ r, input, ctx, ticked, onTick }: { r: PlanResult; input: PlanInput; ctx: PlanContext; ticked: string[] | null; onTick: (key: string, on: boolean) => void }) {
  const m = (n: number | null) => money(n, ctx.currency);
  const rows: [string, number, string][] = [
    ['Seats to fill', r.funnel.seats, ''],
    ['Attend a demo', r.funnel.attended, `${r.rates.joined}% of them join`],
    ['Book a demo', r.funnel.booked, `${r.rates.demoAttended}% of them attend`],
    ['Qualified leads', r.funnel.qualified, `${r.rates.demoBooked}% of them book`],
    ['Ad leads', r.funnel.leads, `${r.rates.qualified}% of them qualify`],
    [`Ad leads with a ${ctx.planning.safetyMargin}% margin`, r.funnel.withMargin, 'For bad numbers, duplicates and no-shows'],
  ];
  const product = planMoney(input, ctx.products);
  return (
    <div className="plan-result">
      <Tiles r={r} m={m} />
      {r.warnings.length > 0 && (
        <section className="panel plan-warn" aria-label="Before you go ahead">
          <h2 className="h-icon"><AlertTriangle size={18} aria-hidden /> Before you go ahead</h2>
          <ul>{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </section>
      )}
      <div className="report-two">
        <section className="panel" aria-label="Leads needed">
          <h2>Leads needed, working back from the seats</h2>
          <table className="data plan-funnel">
            <tbody>{rows.map(([label, n, why]) => <tr key={label}><th scope="row">{label}<small className="muted d-block">{why}</small></th><td className="num"><b>{count(n)}</b></td></tr>)}</tbody>
          </table>
          <p className="note">Rates from {r.rateSource === 'own' ? 'your own data' : r.rateSource === 'typed' ? 'the rates you typed in settings' : 'starting estimates'}. Change them under <Link to="/performance/settings">Performance settings</Link>.</p>
        </section>
        <section className="panel" aria-label="Timeline">
          <h2 className="h-icon"><CalendarDays size={18} aria-hidden /> When</h2>
          <p className="mt-0">Ads run <b>{r.timeline.adsDays} days</b>, {shortDate(r.timeline.adsStart)} to {shortDate(r.timeline.adsEnd)}.</p>
          {r.timeline.weeks.length > 0 && (
            <div className="scroll">
              <table className="data">
                <thead><tr><th scope="col">Week</th><th scope="col" className="num">New leads</th><th scope="col" className="num">Total so far</th><th scope="col" className="num">Demos to book</th></tr></thead>
                <tbody>{r.timeline.weeks.map((w) => <tr key={w.from}><th scope="row">{shortDate(w.from)} – {shortDate(w.to)}</th><td className="num">{count(w.leads)}</td><td className="num">{count(w.total)}</td><td className="num">{count(w.demos)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <ol className="milestones">{r.timeline.milestones.map((s) => <li key={s.date + s.label}><time dateTime={s.date}>{fullDate(s.date)}</time><span>{s.label}</span></li>)}</ol>
        </section>
      </div>

      <section className="panel" aria-label="Budget">
        <h2 className="h-icon"><Wallet size={18} aria-hidden /> Budget</h2>
        <p className="mt-0">Cost per lead {m(r.budget.cpl)}, from {CPL_FROM[r.budget.cplSource]}.</p>
        <div className="plan-budget">
          <div className="scroll">
            <table className="data">
              <thead><tr><th scope="col">If leads cost</th><th scope="col" className="num">Per lead</th><th scope="col" className="num">Budget</th><th scope="col" className="num">A day</th><th scope="col" className="num">Per admission</th></tr></thead>
              <tbody>{r.budget.scenarios.map((s) => (
                <tr key={s.id} className={s.id === 'expected' ? 'strong' : undefined}><th scope="row">{s.label}</th><td className="num">{m(s.cpl)}</td><td className="num">{m(s.total)}</td><td className="num">{m(s.daily)}</td><td className="num">{m(s.perAdmission)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="scroll">
            <table className="data">
              <thead><tr><th scope="col">Channel</th><th scope="col" className="num">Share</th><th scope="col" className="num">Leads</th><th scope="col" className="num">Budget</th><th scope="col" className="num">A day</th></tr></thead>
              <tbody>{r.budget.channels.map((c) => (
                <tr key={c.network}><th scope="row"><span className="camp-name"><Logo id={c.network} name={c.network} size={16} /> {NET[c.network]}</span></th><td className="num">{c.share}%</td><td className="num">{count(c.leads)}</td><td className="num">{m(c.total)}</td><td className="num">{m(c.daily)}</td></tr>
              ))}</tbody>
              <tfoot>
                {r.budget.reserve > 0 && <tr><th scope="row">Retargeting reserve <small className="muted d-block">10%, for people who saw the ads but did not fill the form. Use it once tracking works.</small></th><td /><td /><td className="num">{m(r.budget.reserve)}</td><td /></tr>}
                <tr><th scope="row">Total</th><td /><td className="num">{count(r.funnel.withMargin)}</td><td className="num">{m(r.budget.total)}</td><td className="num">{m(r.budget.daily)}</td></tr>
              </tfoot>
            </table>
          </div>
        </div>
        {r.budget.affordable !== null && (
          <p className={`afford ${r.budget.overAffordable ? 'bad' : ''}`}>
            {product.name || 'This course'} lets ads spend up to <b>{m(r.budget.affordable)}</b> per admission; this plan expects <b>{m(r.budget.perAdmission)}</b>.
            {' '}Fees from {count(r.funnel.seats)} seats: {m(r.budget.revenue)}. Left after teaching, other costs and ads: <b>{m(r.budget.profitAfterAds)}</b>.
          </p>
        )}
      </section>

      <div className="report-two">
        <section className="panel" aria-label="Ads">
          <h2 className="h-icon"><Lightbulb size={18} aria-hidden /> Ads and channels</h2>
          <ul className="plan-list">{r.ads.channels.map((c) => (
            <li key={c.network}><Logo id={c.network} name={c.network} size={18} /><div><b>{NET[c.network]}: {count(c.total)} ads</b><p className="muted mb-0">{c.note}</p></div></li>
          ))}</ul>
          <p className="note">
            {r.ads.angles} different messages, for example the job it leads to, the course and trainers, and the batch date with seats left.
            {' '}{r.ads.refreshFrom === 'competitors' ? `New ads every ${r.ads.refreshDays} days, because competitor ads that worked ran about that long.` : `New ads every ${r.ads.refreshDays} days; Puppy will use your competitors' ads to judge this once it has seen enough of them.`}
          </p>
        </section>
        <section className="panel" aria-label="Counselors">
          <h2 className="h-icon"><Users size={18} aria-hidden /> Counselors</h2>
          <p className="mt-0"><b>{r.counselors.needed} counselor{r.counselors.needed === 1 ? '' : 's'}</b> for about {count(r.counselors.leadsPerDay)} new leads a day and {count(r.counselors.callsPerDay)} calls (a first call and two follow-ups each).</p>
          <p className="muted">{r.counselors.note}</p>
          <p className="note">Change how counselors are counted under <Link to="/performance/settings">Performance settings</Link>.</p>
        </section>
      </div>

      <section className="panel" aria-label="Checklist">
        <h2 className="h-icon"><Check size={18} aria-hidden /> Ready to start?</h2>
        {ticked === null && <p className="note mt-0 mb-3">Save the plan to tick items off.</p>}
        <ul className="plan-checks">{r.checklist.map((c) => {
          const auto = c.status !== 'check';
          const done = auto ? c.status === 'ok' : !!ticked?.includes(c.key);
          return (
            <li key={c.key} className={done ? 'done' : c.status === 'missing' ? 'missing' : undefined}>
              {auto ? <span className="check-auto" aria-hidden>{done ? <Check size={18} /> : <AlertTriangle size={18} />}</span>
                : <input type="checkbox" id={`chk-${c.key}`} checked={done} disabled={ticked === null} onChange={(e) => onTick(c.key, e.target.checked)} />}
              <label htmlFor={auto ? undefined : `chk-${c.key}`}><b>{c.label}</b><small className="muted d-block">{c.detail}{auto && <> · {done ? 'Puppy checked this' : 'Missing'}</>}</small></label>
            </li>
          );
        })}</ul>
      </section>
    </div>
  );
}

/** The three ways to go on from a plan. The owner picks one. */
function Next({ r, input, ctx, saved, owner, canCreate, busy, onSave }: { r: PlanResult; input: PlanInput; ctx: PlanContext; saved: boolean; owner: boolean; canCreate: boolean; busy: boolean; onSave: () => void }) {
  const navigate = useNavigate();
  const [msg, setMsg] = useState('');
  const [sending, setSending] = useState(false);
  const money0 = (n: number) => money(n, ctx.currency);
  const product = planMoney(input, ctx.products);
  const ideas = async () => {
    if (!window.confirm('Claude will write ad ideas for this batch. Each set costs about ₹20 to ₹30 on your Anthropic account. Go ahead?')) return;
    setSending(true); setMsg('');
    const lang = input.language;
    const brief = {
      product: (product.name || input.name).slice(0, 200),
      offer: [product.fee > 0 && `Fee ${money0(product.fee)}`, `new batch starts ${fullDate(input.startDate)}${input.startTime ? ` at ${input.startTime}` : ''}`, `${input.seats} seats`, MODES.find(([id]) => id === input.mode)?.[1]].filter(Boolean).join(', ').slice(0, 1500),
      city: input.city.slice(0, 150), language: lang,
      notes: `Ads for the batch "${input.name}". Write ${r.ads.angles} clearly different messages (for example the job it leads to, the course and trainers, and the batch date with seats left), for ${r.ads.channels.map((c) => NET[c.network]).join(' and ')}. The ads must bring about ${r.funnel.withMargin} leads in ${r.timeline.adsDays} days, so aim at people ready to join soon.`.slice(0, 3000),
    };
    try { await http.post('/ideas', brief); navigate('/ideas'); } catch (e) { setMsg(errorText(e)); } finally { setSending(false); }
  };
  return (
    <section className="panel no-print" aria-label="What next">
      <h2>What next? Pick one</h2>
      <div className="plan-next">
        <div className="next-card">
          <h3><Save size={18} aria-hidden /> A. The plan only</h3>
          <p className="muted">Keep the plan, print it or share it, and run the ads yourself. Puppy tracks it once it is saved.</p>
          <div className="next-actions">
            {owner && <Button onClick={onSave} disabled={busy}>{saved ? 'Save changes' : 'Save plan'}</Button>}
            <Button variant="outline-secondary" onClick={() => window.print()}><Printer size={16} aria-hidden /> Print</Button>
          </div>
        </div>
        <div className="next-card">
          <h3><Lightbulb size={18} aria-hidden /> B. Plan and ad ideas</h3>
          <p className="muted">Also ask Claude for ads for this batch, using its date, fee, city and language. About ₹20 to ₹30 a set.</p>
          <div className="next-actions">
            {owner ? <Button variant="outline-primary" onClick={ideas} disabled={sending}>{sending ? 'Sending…' : 'Write ad ideas'}</Button> : <small className="muted">Only the owner can ask for ideas.</small>}
          </div>
          {msg && <p className="text-danger small mb-0" role="alert">{msg}</p>}
        </div>
        {canCreate ? <div className="next-card">
          <h3><Rocket size={18} aria-hidden /> C. Create an ad</h3>
          <p className="muted">Puppy creates the ad in your Meta ad account, paused, for you to check and start. You make one ad at a time; building every campaign from the plan comes later.</p>
          <div className="next-actions"><Link className="btn btn-outline-primary" to="/create/new">Create ad</Link></div>
        </div> : <div className="next-card off">
          <h3><Rocket size={18} aria-hidden /> C. Paused campaigns</h3>
          <p className="muted">Puppy builds the campaigns in your ad account, paused, for you to check and start. Coming once Puppy can publish ads.</p>
          <div className="next-actions"><span className="pill quiet">Coming later</span></div>
        </div>}
      </div>
    </section>
  );
}

function PacePill({ a }: { a: PlanActual }) {
  const p = PACE[a.pace];
  return <span className={`pill ${p.tone}`}>{p.label}</span>;
}

/** Which campaigns run this batch, so Puppy can compare the plan with what happens. */
function CampaignPicks({ form, setForm, ctx }: { form: Form; setForm: (f: Form) => void; ctx: PlanContext }) {
  const [find, setFind] = useState('');
  const picked = new Map((form.campaigns ?? []).map((c) => [c.id, c]));
  // Keep campaigns picked earlier even if they no longer spend.
  const all = [...ctx.campaigns, ...[...picked.values()].filter((c) => !ctx.campaigns.some((x) => x.id === c.id)).map((c) => ({ ...c, network: 'meta' as PlanChannel }))];
  const shown = all.filter((c) => !find || c.name.toLowerCase().includes(find.toLowerCase()));
  const toggle = (c: { id: string; name: string }) => {
    const next = new Map(picked);
    if (next.has(c.id)) next.delete(c.id); else next.set(c.id, { id: c.id, name: c.name });
    setForm({ ...form, campaigns: [...next.values()] });
  };
  return (
    <fieldset className="wide plan-camps">
      <legend>Campaigns that run this batch <small className="muted">({picked.size} picked, to compare the plan with what happens)</small></legend>
      {all.length ? <>
        {all.length > 8 && <input className="form-control mb-2" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a campaign" aria-label="Find a campaign" />}
        <div className="camp-picks">{shown.map((c) => (
          <label key={c.id} className="check"><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c)} /> {c.name}</label>
        ))}</div>
      </> : <p className="muted mb-0">No campaigns spent in the last 90 days. Make the campaigns, then come back and pick them.</p>}
    </fieldset>
  );
}

/** The saved plan against what happened, up to yesterday. */
function Actual({ a, plan, ctx }: { a: PlanActual; plan: PlanDto; ctx: PlanContext }) {
  const m = (n: number | null) => money(n, ctx.currency);
  const r = plan.result;
  const live = a.pace !== 'no_campaigns' && a.pace !== 'not_started';
  const vs = (p: string) => <small className="muted">plan {p}</small>;
  return (
    <section className="panel plan-actual" aria-label="Plan vs actual">
      <div className="panel-head">
        <h2 className="h-icon"><CalendarDays size={18} aria-hidden /> Plan vs actual</h2>
        <span><PacePill a={a} /> {live && <small className="muted">to {shortDate(a.asOf)}, day {a.elapsed} of {r.timeline.adsDays}</small>}</span>
      </div>
      {live && (
        <dl className="kpi-grid plan-tiles">
          <div className="kpi"><dt>Ad leads</dt><dd>{count(a.toDate.leads)}</dd>{vs(count(a.toDate.planLeads))}{a.toDate.crmLeads > 0 && <small className="muted"> · {count(a.toDate.crmLeads)} in the CRM</small>}</div>
          <div className="kpi"><dt>Spent</dt><dd>{m(a.toDate.spend)}</dd>{vs(m(a.toDate.planSpend))}</div>
          <div className="kpi"><dt>Cost per lead</dt><dd>{m(a.toDate.cpl)}</dd>{vs(m(a.toDate.planCpl))}</div>
          <div className="kpi"><dt>Admissions</dt><dd>{count(a.joined)} <small className="muted">of {count(r.funnel.seats)}</small></dd><small className="muted">about {count(a.projected.admissions)} expected at this pace</small></div>
        </dl>
      )}
      <ul className="plan-advice">{a.advice.map((t) => <li key={t}>{t}</li>)}</ul>
      {live && (
        <div className="report-two">
          <div className="scroll">
            <table className="data">
              <thead><tr><th scope="col">Week</th><th scope="col" className="num">Planned leads</th><th scope="col" className="num">Ad leads</th><th scope="col" className="num">In CRM</th><th scope="col" className="num">Spent</th></tr></thead>
              <tbody>{a.weeks.map((w) => (
                <tr key={w.from} className={w.future ? 'future' : undefined}>
                  <th scope="row">{shortDate(w.from)} – {shortDate(w.to)}</th><td className="num">{count(w.planLeads)}</td>
                  <td className="num">{w.future ? '–' : count(w.leads)}</td><td className="num">{w.future ? '–' : count(w.crmLeads)}</td><td className="num">{w.future ? '–' : m(w.spend)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {a.steps.some((s) => s.actual !== null) && <div className="scroll">
            <table className="data">
              <thead><tr><th scope="col">Step</th><th scope="col" className="num">Plan</th><th scope="col" className="num">So far</th><th scope="col" className="num">People</th></tr></thead>
              <tbody>{a.steps.map((s) => (
                <tr key={s.id} className={s.weak ? 'weak' : undefined}>
                  <th scope="row">{s.label}{s.weak && <span className="pill warn ms-2">Behind plan</span>}</th>
                  <td className="num">{s.plan}%</td><td className="num">{s.actual === null ? '–' : `${s.actual}%`}</td><td className="num">{count(s.to)} of {count(s.from)}</td>
                </tr>
              ))}</tbody>
            </table>
            <p className="note">Students take weeks to decide, so attending and joining are judged on the plan's rates until the ads end. Expected admissions allow for the {ctx.planning.safetyMargin}% margin.</p>
          </div>}
        </div>
      )}
    </section>
  );
}

function Editor({ form, setForm, ctx, owner }: { form: Form; setForm: (f: Form) => void; ctx: PlanContext; owner: boolean }) {
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });
  const setP = (k: keyof Form['product'], v: string) => setForm({ ...form, product: { ...form.product, [k]: v } });
  const toggle = (n: PlanChannel, on: boolean) => set('channels', on ? [...new Set([...form.channels, n])] : form.channels.filter((c) => c !== n));
  const own = ctx.own?.enough;
  return (
    <form className="panel plan-form no-print" onSubmit={(e) => e.preventDefault()}>
      <fieldset disabled={!owner} className="set-grid">
        <label className="wide">Name of this plan<input className="form-control" required maxLength={100} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="For example: Java full stack, February batch" /></label>
        <label>What you are selling
          <select className="form-select" value={form.productId ?? ''} onChange={(e) => { const id = e.target.value || null; const p = ctx.products.find((x) => x.id === id); setForm({ ...form, productId: id, campaigns: form.campaigns?.length || !p ? form.campaigns : p.campaigns }); }}>
            {ctx.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="">Type the fee for this plan</option>
          </select>
          {!ctx.products.length && <small className="muted">Save products under <Link to="/performance/settings">Performance settings</Link> to pick them here.</small>}
        </label>
        <label>Seats in the batch<input className="form-control" type="number" min={1} max={5000} required value={form.seats} onChange={(e) => set('seats', e.target.value)} /></label>
        {!form.productId && <>
          <label>Course or product name<input className="form-control" maxLength={100} value={form.product.name} onChange={(e) => setP('name', e.target.value)} /></label>
          <label>Fee one student pays ({ctx.currency})<input className="form-control" type="number" min={0} value={form.product.fee} onChange={(e) => setP('fee', e.target.value)} /></label>
          <label>Cost to teach one student<input className="form-control" type="number" min={0} value={form.product.deliveryCost} onChange={(e) => setP('deliveryCost', e.target.value)} /></label>
          <label>Other selling cost per student<input className="form-control" type="number" min={0} value={form.product.otherCost} onChange={(e) => setP('otherCost', e.target.value)} /></label>
          <label>Profit wanted per student<input className="form-control" type="number" min={0} value={form.product.profitWanted} onChange={(e) => setP('profitWanted', e.target.value)} /></label>
        </>}
        <label>Batch starts on<input className="form-control" type="date" required min={planAddDays(ctx.today, 1)} value={form.startDate} onChange={(e) => set('startDate', e.target.value)} /></label>
        <label><span>At <small className="muted">(optional)</small></span><input className="form-control" type="time" value={form.startTime} onChange={(e) => set('startTime', e.target.value)} /></label>
        <label>How it is taught<select className="form-select" value={form.mode} onChange={(e) => set('mode', e.target.value as PlanMode)}>{MODES.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></label>
        <label><span>City or area <small className="muted">(optional)</small></span><input className="form-control" maxLength={100} value={form.city} onChange={(e) => set('city', e.target.value)} placeholder="For example: Hyderabad" /></label>
        <label>Language of the ads<select className="form-select" value={form.language} onChange={(e) => set('language', e.target.value as PlanInput['language'])}>{LANGS.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></label>
        <div className="plan-channels">
          <span className="label">Channels</span>
          {(['meta', 'google'] as PlanChannel[]).map((n) => {
            const c = ctx.channels.find((x) => x.network === n);
            return <label key={n} className="check"><input type="checkbox" checked={form.channels.includes(n)} onChange={(e) => toggle(n, e.target.checked)} /> <span><b>{NET[n]}</b><small className="muted">{c?.connected ? (c.leads ? `${count(c.leads)} leads at ${money(c.cpl, ctx.currency)} in 90 days` : 'Connected, no leads yet') : 'Not connected yet'}</small></span></label>;
          })}
        </div>
        <label><span>Most you want to spend <small className="muted">(optional)</small></span><input className="form-control" type="number" min={0} value={form.maxBudget} onChange={(e) => set('maxBudget', e.target.value)} placeholder="No limit" /></label>
        <label><span>Expected cost per lead <small className="muted">(optional)</small></span><input className="form-control" type="number" min={0} value={form.cplOverride} onChange={(e) => set('cplOverride', e.target.value)} placeholder="From your accounts" /></label>
        <label>Funnel rates from<select className="form-select" value={form.rateSource} onChange={(e) => set('rateSource', e.target.value as RateSource)}>
          {RATE_SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}{s.id === 'own' && !own ? ' (not enough data yet)' : ''}</option>)}
        </select></label>
        <CampaignPicks form={form} setForm={setForm} ctx={ctx} />
      </fieldset>
    </form>
  );
}

export function PlanPage({ owner, canCreate }: { owner: boolean; canCreate: boolean }) {
  const { data, error, reload } = useApi<Data>('/performance/plans');
  const [plans, setPlans] = useState<PlanDto[]>([]);
  const [open, setOpen] = useState<PlanDto | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => { if (data) { setPlans(data.plans); if (!form) setForm(fresh(data.context)); } }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const ctx = data?.context;
  const input = form ? toInput(form) : null;
  const why = input && ctx ? problem(input, ctx) : null;
  const result = useMemo(() => (input && ctx && !why ? computePlan(input, ctx) : null), [JSON.stringify(input), ctx, why]); // eslint-disable-line react-hooks/exhaustive-deps

  const head = (
    <header className="page-head">
      <div><h1>Performance</h1><p className="muted">Plan a new batch: the leads, ads, counselors, budget and channels it needs, worked back from the seats.</p></div>
      {owner && <div className="controls no-print"><Link className="btn btn-outline-secondary" to="/performance/settings"><Settings2 size={16} aria-hidden /> Settings and CRM</Link></div>}
    </header>
  );
  if (!data || !ctx || !form || !input) return <div className="page">{head}<PerfTabs /><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;

  const start = (p: PlanDto | null) => { setOpen(p); setForm(p ? toForm(p.input) : fresh(ctx)); setMsg(''); window.scrollTo({ top: 0 }); };
  const save = async () => {
    if (!input.name) return setMsg('Give the plan a name first.');
    if (why) return setMsg(why);
    setBusy(true); setMsg('');
    try {
      const res = open ? await http.put<PlanDto>(`/performance/plans/${open.id}`, input) : await http.post<PlanDto>('/performance/plans', input);
      const all = await http.get<Data>('/performance/plans');
      setPlans(all.data.plans); setOpen(all.data.plans.find((p) => p.id === res.data.id) ?? res.data); setMsg('Saved.');
    } catch (e) { setMsg(errorText(e)); } finally { setBusy(false); }
  };
  const remove = async (p: PlanDto) => {
    if (!window.confirm(`Remove the plan "${p.input.name}"?`)) return;
    try { await http.delete(`/performance/plans/${p.id}`); setPlans(plans.filter((x) => x.id !== p.id)); if (open?.id === p.id) start(null); } catch (e) { window.alert(errorText(e)); }
  };
  const tick = async (key: string, on: boolean) => {
    if (!open) return;
    const ticked = on ? [...open.ticked, key] : open.ticked.filter((k) => k !== key);
    setOpen({ ...open, ticked });
    try { const res = await http.put<PlanDto>(`/performance/plans/${open.id}/ticks`, { ticked }); setPlans(plans.map((p) => (p.id === open.id ? { ...res.data, actual: p.actual } : p))); } catch (e) { setMsg(errorText(e)); }
  };
  const m = (n: number) => money(n, ctx.currency);

  return (
    <div className="page plan-page">
      {head}
      <PerfTabs />
      <div className="perf">
        <section className="panel no-print" aria-label="Your plans">
          <div className="panel-head">
            <h2>Your plans</h2>
            {owner && <Button size="sm" variant="outline-primary" onClick={() => start(null)}><Plus size={16} aria-hidden /> New plan</Button>}
          </div>
          {!plans.length ? <p className="muted mb-0">No plans yet. Fill in the batch below and save it.</p> : (
            <div className="scroll">
              <table className="data">
                <thead><tr><th scope="col">Plan</th><th scope="col">Starts</th><th scope="col" className="num">Seats</th><th scope="col" className="num">Leads</th><th scope="col" className="num">Budget</th><th scope="col">Ready</th><th scope="col">How it is going</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
                <tbody>{plans.map((p) => {
                  const manual = p.result.checklist.filter((c) => c.status === 'check');
                  const ready = p.result.checklist.filter((c) => c.status === 'ok').length + manual.filter((c) => p.ticked.includes(c.key)).length;
                  return (
                    <tr key={p.id} className={open?.id === p.id ? 'strong' : undefined}>
                      <th scope="row">{p.input.name}<small className="muted d-block">by {p.createdBy || 'someone'}</small></th>
                      <td>{fullDate(p.input.startDate)}</td><td className="num">{count(p.result.funnel.seats)}</td><td className="num">{count(p.result.funnel.withMargin)}</td><td className="num">{m(p.result.budget.total)}</td>
                      <td>{ready} of {p.result.checklist.length}</td>
                      <td>{p.actual ? <PacePill a={p.actual} /> : null}</td>
                      <td className="row-actions">
                        <Button size="sm" variant="outline-secondary" onClick={() => start(p)}><Pencil size={14} aria-hidden /> Open</Button>
                        {owner && <Button size="sm" variant="outline-danger" onClick={() => remove(p)} aria-label={`Remove ${p.input.name}`}><Trash2 size={14} aria-hidden /></Button>}
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </section>

        <h2 className="plan-title">{open ? open.input.name : form.name || 'New plan'}{open && <small className="muted"> · saved {shortDate(open.updatedAt.slice(0, 10))}</small>}</h2>
        <p className="print-only">{input.seats} seats, starting {fullDate(input.startDate)}{input.startTime ? ` at ${input.startTime}` : ''}{input.city ? `, ${input.city}` : ''}.</p>
        {open?.actual && <Actual a={open.actual} plan={open} ctx={ctx} />}
        <Editor form={form} setForm={setForm} ctx={ctx} owner={owner} />
        {msg && <p className={msg === 'Saved.' ? 'text-success' : 'text-danger'} role="status">{msg}</p>}
        {why ? <div className="panel empty"><CircleDashed size={22} aria-hidden /><p>{why}</p></div> : result && <>
          <Result r={result} input={input} ctx={ctx} ticked={open ? open.ticked : null} onTick={tick} />
          <Next r={result} input={input} ctx={ctx} saved={!!open} owner={owner} canCreate={canCreate} busy={busy} onSave={save} />
        </>}
        <p className="note">A plan is advice: Puppy changes nothing in your ad accounts. Numbers come from your settings and the last 90 days, worked out again each time you open a plan.</p>
      </div>
    </div>
  );
}
