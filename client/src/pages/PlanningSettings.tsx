import {
  ESTIMATE_RATES, MIN_OWN_LEADS, RATE_STEPS, affordablePerAdmission,
  type CounselorMethod, type FunnelRates, type PlanningDto, type PlanningSettings, type ProductDto, type ProductInput, type RateSource,
} from '@puppy/shared';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from 'react-bootstrap';
import { errorText, http } from '../lib/api';
import { count, money, shortDate } from '../lib/format';

/** One in how many leads joins, from step rates in percent. */
const oneIn = (r: Record<keyof FunnelRates, number | null>) => {
  const all = RATE_STEPS.reduce<number | null>((p, s) => (p === null || r[s.id] === null ? null : p * (r[s.id]! / 100)), 1);
  return all ? Math.round(1 / all) : null;
};

const BLANK: ProductInput = { name: '', fee: 0, deliveryCost: 0, otherCost: 0, profitWanted: 0, campaigns: [] };

function ProductForm({ data, start, onDone }: { data: PlanningDto; start: ProductDto | null; onDone: () => void }) {
  const [p, setP] = useState<ProductInput>(start ?? BLANK);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const m = (n: number) => money(n, data.currency);
  const left = affordablePerAdmission(p);
  const num = (k: 'fee' | 'deliveryCost' | 'otherCost' | 'profitWanted', label: string, hint: string) => (
    <label>{label}
      <input className="form-control" type="number" min={0} step={500} value={p[k] || ''} placeholder="0" onChange={(e) => setP({ ...p, [k]: Number(e.target.value) })} />
      <small className="muted">{hint}</small>
    </label>
  );
  const picked = new Set(p.campaigns.map((c) => c.id));
  const shown = data.campaigns.filter((c) => c.name.toLowerCase().includes(find.toLowerCase()));
  const toggle = (c: { id: string; name: string }) => setP({ ...p, campaigns: picked.has(c.id) ? p.campaigns.filter((x) => x.id !== c.id) : [...p.campaigns, { id: c.id, name: c.name }] });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      if (start) await http.put(`/performance/products/${start.id}`, p); else await http.post('/performance/products', p);
      onDone();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return (
    <form className="product-form" onSubmit={save}>
      <h3>{start ? `Change ${start.name}` : 'Add a product'}</h3>
      <div className="set-grid">
        <label className="wide">Name<input className="form-control" value={p.name} maxLength={100} onChange={(e) => setP({ ...p, name: e.target.value })} placeholder="For example: Forward Deployed Engineer course" /></label>
        {num('fee', `Fee one student pays (${data.currency})`, 'After discounts, before tax')}
        {num('deliveryCost', 'Cost to teach one student', 'Trainers, labs, rooms, material')}
        {num('otherCost', 'Other selling cost per student', 'Counselor pay, tools, commissions')}
        {num('profitWanted', 'Profit wanted per student', 'What must be left after all costs and ads')}
      </div>
      <p className={`afford ${left > 0 ? '' : 'bad'}`} role="status">
        {left > 0 ? <>Ads may spend up to <b>{m(left)}</b> to get one paid admission.</> : <>Nothing is left for ads: the costs and profit add up to the fee or more.</>}
      </p>
      <fieldset>
        <legend>Campaigns that sell it <small className="muted">({picked.size} picked)</small></legend>
        {data.campaigns.length ? <>
          {data.campaigns.length > 8 && <input className="form-control mb-2" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a campaign" aria-label="Find a campaign" />}
          <div className="camp-picks">{shown.map((c) => (
            <label key={c.id} className="check"><input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c)} /> {c.name}</label>
          ))}</div>
        </> : <p className="muted mb-0">No campaigns spent in the last 90 days. You can link them later.</p>}
      </fieldset>
      <div className="set-save">
        <Button type="submit" disabled={busy || !p.name.trim() || p.fee <= 0}>{start ? 'Save product' : 'Add product'}</Button>
        <Button variant="outline-secondary" onClick={onDone}>Cancel</Button>
        {error && <span className="text-danger" role="alert">{error}</span>}
      </div>
    </form>
  );
}

export function ProductsPanel({ data, reload }: { data: PlanningDto; reload: () => void }) {
  const [editing, setEditing] = useState<ProductDto | 'new' | null>(null);
  const m = (n: number) => money(n, data.currency);
  const remove = async (p: ProductDto) => {
    if (!window.confirm(`Remove ${p.name}? Saved plans keep their own numbers.`)) return;
    try { await http.delete(`/performance/products/${p.id}`); reload(); } catch (e) { window.alert(errorText(e)); }
  };
  const done = () => { setEditing(null); reload(); };
  return (
    <section className="panel perf-settings" aria-label="Products">
      <div className="panel-head">
        <h2>Products and courses</h2>
        {!editing && <Button size="sm" onClick={() => setEditing('new')}><Plus size={16} aria-hidden /> Add product</Button>}
      </div>
      <p className="muted">Save what you sell once, with its fee and costs, so Puppy knows what one admission may cost in ads. You can also skip this and type the numbers into each plan.</p>
      {data.products.length > 0 && (
        <div className="scroll">
          <table className="data product-table">
            <thead><tr><th scope="col">Product</th><th scope="col" className="num">Fee</th><th scope="col" className="num">Costs</th><th scope="col" className="num">Profit wanted</th><th scope="col" className="num">Ads may spend per admission</th><th scope="col">Campaigns</th><th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
            <tbody>{data.products.map((p) => (
              <tr key={p.id}>
                <th scope="row">{p.name}</th><td className="num">{m(p.fee)}</td><td className="num">{m(p.deliveryCost + p.otherCost)}</td><td className="num">{m(p.profitWanted)}</td>
                <td className={`num ${p.affordable > 0 ? '' : 'text-danger'}`}><b>{p.affordable > 0 ? m(p.affordable) : 'Nothing left'}</b></td>
                <td>{p.campaigns.length ? count(p.campaigns.length) : <span className="muted">None yet</span>}</td>
                <td className="num"><span className="controls">
                  <Button size="sm" variant="outline-secondary" onClick={() => setEditing(p)} aria-label={`Change ${p.name}`}><Pencil size={15} aria-hidden /></Button>
                  <Button size="sm" variant="outline-secondary" onClick={() => remove(p)} aria-label={`Remove ${p.name}`}><Trash2 size={15} aria-hidden /></Button>
                </span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!data.products.length && !editing && <p className="mb-0">No products saved yet.</p>}
      {editing && <ProductForm key={editing === 'new' ? 'new' : editing.id} data={data} start={editing === 'new' ? null : editing} onDone={done} />}
    </section>
  );
}

const SOURCES: { id: RateSource; label: string; hint: string }[] = [
  { id: 'own', label: 'My own data', hint: `From your ads and CRM. Until there are ${MIN_OWN_LEADS} old-enough leads and 3 admissions, plans use the rates you type.` },
  { id: 'typed', label: 'Rates I type', hint: 'Your own numbers, used in every plan.' },
  { id: 'estimate', label: 'Starting estimates', hint: 'Example numbers from the CodeBegun playbook. Plans say "estimate" on every number.' },
];
const METHODS: { id: CounselorMethod; label: string; hint: string; off?: boolean }[] = [
  { id: 'capacity', label: 'What one counselor can handle', hint: 'You say how many new leads one counselor can call in a day within the first-call target.' },
  { id: 'fixed', label: 'A fixed rule', hint: 'One counselor for every so many new leads a day.' },
  { id: 'crm', label: 'From CRM call data', hint: 'Coming later: needs a CRM that shares each counselor\'s calls.', off: true },
];

export function PlanningPanel({ data, onSaved }: { data: PlanningDto; onSaved: (d: PlanningDto) => void }) {
  const [s, setS] = useState<PlanningSettings>(data.settings);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<[string, boolean] | null>(null);
  useEffect(() => setS(data.settings), [data.settings]);
  const own = data.own;
  const set = <K extends keyof PlanningSettings>(k: K, v: PlanningSettings[K]) => setS({ ...s, [k]: v });
  const int = (k: 'leadsPerCounselor' | 'fixedLeadsPerCounselor' | 'lagDays' | 'budgetStep' | 'safetyMargin', min: number, max: number) => (
    <input className="form-control" type="number" min={min} max={max} value={s[k]} onChange={(e) => set(k, Number(e.target.value))} />
  );
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try { onSaved((await http.put<PlanningDto>('/performance/planning', s)).data); setMsg(['Saved.', true]); } catch (err) { setMsg([errorText(err), false]); } finally { setBusy(false); }
  };
  const ownOneIn = own ? oneIn(own.rates) : null;
  return (
    <form className="panel perf-settings" onSubmit={save} aria-label="Planning">
      <h2>Planning</h2>
      <p className="muted">Plans for a new batch work backwards from the seats to the leads, counselors and budget needed. These are the numbers they start from.</p>

      <fieldset><legend>Funnel rates come from</legend>
        <div className="set-checks">{SOURCES.map((o) => (
          <label key={o.id} className="check"><input type="radio" name="rateSource" checked={s.rateSource === o.id} onChange={() => set('rateSource', o.id)} /> <span><b>{o.label}</b><small className="muted">{o.hint}</small></span></label>
        ))}</div>
      </fieldset>
      <div className="scroll mt-3">
        <table className="data rate-table">
          <thead><tr><th scope="col">Step</th><th scope="col" className="num">Your data</th><th scope="col" className="num">Typed</th><th scope="col" className="num">Starting estimate</th></tr></thead>
          <tbody>{RATE_STEPS.map((r) => {
            const [part, whole] = own ? ({ qualified: [own.counts.qualified, own.leads], demoBooked: [own.counts.demoBooked, own.counts.qualified], demoAttended: [own.counts.demoAttended, own.counts.demoBooked], joined: [own.counts.joined, own.counts.demoAttended] } as const)[r.id] : [0, 0];
            return (
              <tr key={r.id}>
                <th scope="row">{r.label}</th>
                <td className="num">{own && own.rates[r.id] !== null ? <>{own.rates[r.id]}%<small className="muted d-block">{count(part)} of {count(whole)}</small></> : <span className="muted">No data</span>}</td>
                <td className="num"><span className="input-group input-group-sm rate-input"><input className="form-control" type="number" min={0.1} max={100} step={0.1} aria-label={`${r.label}, typed`} value={s.rates[r.id]} onChange={(e) => set('rates', { ...s.rates, [r.id]: Number(e.target.value) })} /><span className="input-group-text">%</span></span></td>
                <td className="num">{ESTIMATE_RATES[r.id]}%</td>
              </tr>
            );
          })}</tbody>
          <tfoot><tr>
            <th scope="row">Leads for one admission</th>
            <td className="num">{ownOneIn ? `1 in ${count(ownOneIn)}` : '–'}</td>
            <td className="num">{oneIn(s.rates) ? `1 in ${count(oneIn(s.rates)!)}` : '–'}</td>
            <td className="num">1 in {count(oneIn(ESTIMATE_RATES)!)}</td>
          </tr></tfoot>
        </table>
      </div>
      <p className="note">
        {own ? <>Your data: {count(own.leads)} leads from your ad campaigns, created {shortDate(own.from)} to {shortDate(own.to)}, so each had at least {s.lagDays} days to move. </> : 'Connect an ad account and your CRM to see your own rates. '}
        {own && !own.enough && <b>That is not enough to plan on yet ({MIN_OWN_LEADS} leads and 3 admissions needed). </b>}
        A CRM shows only where each lead is now, so a lead marked lost counts only as a lead, even if it came to a demo first.
      </p>

      <fieldset className="mt-4"><legend>Counselors needed are worked out by</legend>
        <div className="set-checks">{METHODS.map((o) => (
          <label key={o.id} className="check"><input type="radio" name="counselorMethod" disabled={o.off} checked={s.counselorMethod === o.id} onChange={() => set('counselorMethod', o.id)} /> <span><b>{o.label}</b><small className="muted">{o.hint}</small></span></label>
        ))}</div>
      </fieldset>
      <div className="set-grid mt-3">
        {s.counselorMethod === 'capacity'
          ? <label>New leads one counselor handles a day{int('leadsPerCounselor', 1, 500)}<small className="muted">Calling each within 5 minutes, with follow-ups.</small></label>
          : <label>One counselor for every{' '}<span className="input-group">{int('fixedLeadsPerCounselor', 1, 500)}<span className="input-group-text">new leads a day</span></span></label>}
        <label>Working hours
          <span className="input-group"><input className="form-control" type="time" aria-label="Working day starts" value={s.workStart} onChange={(e) => set('workStart', e.target.value)} /><span className="input-group-text">to</span><input className="form-control" type="time" aria-label="Working day ends" value={s.workEnd} onChange={(e) => set('workEnd', e.target.value)} /></span>
          <small className="muted">Leads outside these hours wait for the next morning.</small>
        </label>
      </div>

      <fieldset className="mt-4"><legend>Judging and safety</legend>
        <div className="set-grid">
          <label>Wait before judging a lead<span className="input-group">{int('lagDays', 0, 120)}<span className="input-group-text">days</span></span><small className="muted">A lead from yesterday cannot have joined yet.</small></label>
          <label>Biggest budget increase suggested<span className="input-group">{int('budgetStep', 5, 100)}<span className="input-group-text">% a week</span></span><small className="muted">Never above the monthly ceiling.</small></label>
          <label>Extra leads planned on top<span className="input-group">{int('safetyMargin', 0, 200)}<span className="input-group-text">%</span></span><small className="muted">For no-shows, duplicates and slow weeks.</small></label>
        </div>
      </fieldset>
      <div className="set-save"><Button type="submit" disabled={busy}>Save planning</Button>{msg && <span className={msg[1] ? 'text-success' : 'text-danger'} role="status">{msg[0]}</span>}</div>
    </form>
  );
}
