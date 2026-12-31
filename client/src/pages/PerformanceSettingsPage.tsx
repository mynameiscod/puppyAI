import {
  LIVE_NETWORKS, networkName, ALERT_KINDS, CALL_FIELDS, CALL_SOURCES, EMPTY_CALL_MAPPING, REVIEW_RATE, type CallField, type CallMapping, type CallSource, type CallsSetupDto, CRM_CHOICES, CRM_FIELDS, dailyLimitOf, FUNNEL_STEPS, REASON_GROUPS,
  type CrmDto, type CrmField, type CrmMapping, type CrmProvider, type CrmRow, type CrmTestDto, type FunnelStep, type PerformanceDto, type ReasonGroup, type PerformanceSettings, type PlanningDto,
} from '@puppy/shared';
import { ArrowLeft, Check, FileUp, Headphones, Lock, RefreshCw, Trash2, Webhook } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { ago, count } from '../lib/format';
import { PlanningPanel, ProductsPanel } from './PlanningSettings';

const EMPTY: CrmMapping = { id: '', created: '', campaign: '', campaignId: '', adId: '', stage: '', fee: '', source: '', counselor: '', firstCall: '', lostReason: '', stageAt: '' };
/** Header names that usually mean each field, to fill the mapping in for the owner. */
const LIKELY: Record<CrmField, RegExp> = {
  id: /^(_?id|lead.?id|lead.?no|record.?id)$/i, created: /creat|date|added|time/i, campaign: /campaign(?!.?id)|utm.?campaign|^source$/i,
  campaignId: /campaign.?id/i, adId: /^ad.?id$|utm.?content|ad_id/i, stage: /^(?!.*(updated|changed|time|date)).*(stage|status)/i, fee: /fee|paid|amount|payment|collected/i,
  source: /^(lead.?)?source$|^channel$/i, counselor: /counsel|assigned|owner|agent/i, firstCall: /first.?call/i, lostReason: /lost.?reason|reason/i,
  stageAt: /(stage|status).?(updated|changed|time|date)/i,
};
const guess = (names: string[]): CrmMapping =>
  Object.fromEntries(CRM_FIELDS.map((f) => [f.id, names.find((n) => LIKELY[f.id].test(n.split('.').pop()!)) ?? ''])) as CrmMapping;

/** A small CSV reader: quotes, commas and line breaks inside quotes, and Windows line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

function Settings({ data, canCreate, onSaved }: { data: PerformanceDto; canCreate: boolean; onSaved: () => void }) {
  const [s, setS] = useState<PerformanceSettings>(data.settings);
  const [emails, setEmails] = useState(data.settings.channels.emails.join(', '));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<[string, boolean] | null>(null);
  const currency = data.brief?.currency ?? 'INR';
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const body = { ...s, ...(canCreate && { dailyBudgetLimit: dailyLimitOf(s, currency) }), channels: { ...s.channels, emails: emails.split(/[,\s]+/).filter(Boolean) } };
    try { await http.put('/performance/settings', body); setMsg(['Saved.', true]); onSaved(); } catch (err) { setMsg([errorText(err), false]); } finally { setBusy(false); }
  };
  return (
    <form className="panel perf-settings" onSubmit={save}>
      <h2>Budget and alerts</h2>
      <div className="set-grid">
        <label>Monthly ad budget ceiling ({currency})
          <input className="form-control" type="number" min={0} step={1000} value={s.monthlyBudget ?? ''} placeholder="No ceiling" onChange={(e) => setS({ ...s, monthlyBudget: e.target.value ? Number(e.target.value) : null })} />
          <small className="muted">Puppy warns when the month is on pace to pass it, and never suggests going over it.</small>
        </label>
        {canCreate && <label>Daily limit for ads created in Puppy ({currency})
          <input className="form-control" type="number" min={1} step="any" value={dailyLimitOf(s, currency) ?? ''} placeholder="No limit" onChange={(e) => setS({ ...s, dailyBudgetLimit: e.target.value ? Number(e.target.value) : null })} />
          <small className="muted">All of them together, paused ones too. An ad that would go over it cannot be approved. Ads made elsewhere are not counted.</small>
        </label>}
        <label>Cost per lead counts as jumped at
          <span className="input-group"><input className="form-control" type="number" min={10} max={500} value={s.spikePercent} onChange={(e) => setS({ ...s, spikePercent: Number(e.target.value) })} /><span className="input-group-text">% above normal</span></span>
          <small className="muted">Normal is the campaign's own last 14 days.</small>
        </label>
        <label>Ignore campaigns spending under ({currency} a day)
          <input className="form-control" type="number" min={0} step={100} value={s.minSpend} onChange={(e) => setS({ ...s, minSpend: Number(e.target.value) })} />
          <small className="muted">Small days swing too much to judge.</small>
        </label>
      </div>
      <fieldset className="mt-3"><legend>Alert me about</legend>
        <div className="set-checks">{ALERT_KINDS.map((k) => (
          <label key={k.id} className="check"><input type="checkbox" checked={s.alerts[k.id]} onChange={(e) => setS({ ...s, alerts: { ...s.alerts, [k.id]: e.target.checked } })} /> <span><b>{k.label}</b><small className="muted">{k.hint}</small></span></label>
        ))}</div>
      </fieldset>
      <fieldset className="mt-3"><legend>Send the daily brief and urgent alerts to</legend>
        <div className="set-checks">
          <label className="check"><input type="checkbox" checked disabled /> <span><b>Puppy</b><small className="muted">Always on: the Performance page.</small></span></label>
          <label className="check"><input type="checkbox" checked={s.channels.email} onChange={(e) => setS({ ...s, channels: { ...s.channels, email: e.target.checked } })} /> <span><b>Email</b><small className="muted">The brief at 8 every morning, and urgent alerts as they happen.</small></span></label>
          <label className="check"><input type="checkbox" disabled /> <span><b>WhatsApp</b><small className="muted">Coming soon.</small></span></label>
        </div>
        {s.channels.email && <>
          <label className="d-block mt-2">Email addresses, separated by commas (up to 10)
            <input className="form-control" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="ceo@yourcompany.com, marketing@yourcompany.com" />
          </label>
          {!data.emailReady && <p className="alert alert-warning mt-2 mb-0">Puppy cannot send email yet. Ask the person who runs Puppy to set up email on the Setup page. Your choice is kept until then.</p>}
        </>}
      </fieldset>
      <div className="set-save"><Button type="submit" disabled={busy}>Save settings</Button>{msg && <span className={msg[1] ? 'text-success' : 'text-danger'} role="status">{msg[0]}</span>}</div>
    </form>
  );
}

function Mapping({ names, examples, mapping, setMapping }: { names: string[]; examples: Record<string, string>; mapping: CrmMapping; setMapping: (m: CrmMapping) => void }) {
  return (
    <div className="map-grid">
      {CRM_FIELDS.map((f) => (
        <label key={f.id}><span>{f.label}{f.need ? '' : <small className="muted"> (optional)</small>}</span>
          <select className="form-select" value={mapping[f.id]} onChange={(e) => setMapping({ ...mapping, [f.id]: e.target.value })}>
            <option value="">{f.need ? 'Pick a field' : 'Not in my CRM'}</option>
            {names.map((n) => <option key={n} value={n}>{n}{examples[n] ? ` (e.g. ${examples[n]})` : ''}</option>)}
          </select>
          <small className="muted">{f.hint}</small>
        </label>
      ))}
    </div>
  );
}

function CustomApi({ crm, onSaved }: { crm: CrmDto; onSaved: () => void }) {
  const [url, setUrl] = useState(crm.url);
  const [header, setHeader] = useState(crm.authHeader || 'Authorization');
  const [token, setToken] = useState('');
  const [path, setPath] = useState(crm.recordsPath);
  const [test, setTest] = useState<CrmTestDto | null>(null);
  const [mapping, setMapping] = useState<CrmMapping>(crm.provider === 'custom_api' ? crm.mapping : EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const names = test?.fields.map((f) => f.name) ?? Object.values(crm.mapping).filter(Boolean);
  const examples = Object.fromEntries((test?.fields ?? []).map((f) => [f.name, f.example]));
  const run = async () => {
    setBusy(true); setError('');
    try {
      const t = (await http.post<CrmTestDto>('/crm/test', { url, authHeader: header, token, recordsPath: path })).data;
      setTest(t);
      if (!Object.values(mapping).some(Boolean)) setMapping(guess(t.fields.map((f) => f.name)));
    } catch (e) { setError(errorText(e)); setTest(null); } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError('');
    try { await http.put('/crm', { provider: 'custom_api', url, authHeader: header, token, recordsPath: path, mapping }); setToken(''); onSaved(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="crm-form">
      <p className="muted">Give Puppy a web address that returns your leads as JSON. Puppy only reads it, every 6 hours, for the last 90 days. Add <code>{'{from}'}</code> and <code>{'{to}'}</code> to the address to receive dates, like <code>?from={'{from}'}&amp;to={'{to}'}</code>.</p>
      <div className="set-grid">
        <label className="wide">Web address<input className="form-control" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://crm.yourcompany.com/api/leads?from={from}&to={to}" /></label>
        <label>Key header name<input className="form-control" value={header} onChange={(e) => setHeader(e.target.value)} placeholder="Authorization" /></label>
        <label>Key {crm.tokenSaved && <small className="muted">(saved, hidden; leave empty to keep it)</small>}<input className="form-control" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={crm.tokenSaved ? '••••••••' : 'Your CRM API key'} /></label>
        <label>Where the list sits <small className="muted">(optional)</small><input className="form-control" value={path} onChange={(e) => setPath(e.target.value)} placeholder="For example: data or data.leads" /></label>
      </div>
      <Button variant="outline-secondary" className="mt-3" disabled={busy || url.length < 10} onClick={run}><Webhook size={16} aria-hidden /> Test the address</Button>
      {test && <p className="text-success mt-2 mb-0" role="status"><Check size={16} aria-hidden /> Found {count(test.count)} leads with {test.fields.length} fields. Now match the fields.</p>}
      {(test || crm.provider === 'custom_api') && names.length > 0 && <>
        <h3 className="mt-3">Match your fields</h3>
        <p className="muted small">Puppy keeps only these fields. Names, phone numbers and emails are never read into Puppy.</p>
        <Mapping names={names} examples={examples} mapping={mapping} setMapping={setMapping} />
        <Button className="mt-3" disabled={busy} onClick={save}>Save and read leads</Button>
      </>}
      {error && <p className="text-danger mt-2 mb-0" role="alert">{error}</p>}
    </div>
  );
}

function CsvUpload({ crm, onSaved }: { crm: CrmDto; onSaved: () => void }) {
  const [table, setTable] = useState<string[][] | null>(null);
  const [file, setFile] = useState('');
  const [mapping, setMapping] = useState<CrmMapping>(crm.provider === 'csv' ? crm.mapping : EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<[string, boolean] | null>(null);
  const read = async (f: File | undefined) => {
    setMsg(null);
    if (!f) return;
    if (f.size > 30 * 1024 * 1024) return setMsg(['The file is bigger than 30 MB. Export fewer months.', false]);
    const rows = parseCsv(await f.text());
    if (rows.length < 2) return setMsg(['The file has no rows under its header.', false]);
    setFile(f.name); setTable(rows);
    const head = rows[0]!.map((h) => h.trim());
    if (!Object.values(mapping).some((v) => head.includes(v))) setMapping(guess(head));
  };
  const head = table?.[0]!.map((h) => h.trim()) ?? [];
  const examples = Object.fromEntries(head.map((h, i) => [h, (table?.[1]?.[i] ?? '').slice(0, 30)]));
  const upload = async () => {
    if (!table) return;
    setBusy(true); setMsg(null);
    // Only the mapped columns are sent. Everything else in the file stays on this computer.
    const at = (f: CrmField) => head.indexOf(mapping[f]);
    const rows: CrmRow[] = table.slice(1, 50_001).map((r) => Object.fromEntries(CRM_FIELDS.map((f) => [f.id, at(f.id) >= 0 ? (r[at(f.id)] ?? '').trim() : ''])) as unknown as CrmRow);
    try {
      await http.put('/crm', { provider: 'csv', mapping });
      const res = (await http.post<{ saved: number; skipped: number }>('/crm/import', { rows })).data;
      setMsg([`Saved ${count(res.saved)} leads${res.skipped ? `. ${count(res.skipped)} rows had no ID or date and were skipped` : ''}.`, true]);
      onSaved();
    } catch (e) { setMsg([errorText(e), false]); } finally { setBusy(false); }
  };
  return (
    <div className="crm-form">
      <p className="muted">Export your leads from any CRM or spreadsheet as a CSV file with a header row. Upload a fresh file whenever you want the numbers updated; leads with the same ID are updated, not doubled.</p>
      <label className="file-pick"><FileUp size={18} aria-hidden /> {file || 'Choose a CSV file'}<input type="file" accept=".csv,text/csv" onChange={(e) => read(e.target.files?.[0])} /></label>
      {table && <>
        <p className="small mt-2 mb-0">{count(table.length - 1)} rows, {head.length} columns.</p>
        <h3 className="mt-3">Match your columns</h3>
        <p className="muted small">Only these columns are sent to Puppy. Names, phone numbers and emails stay on this computer.</p>
        <Mapping names={head} examples={examples} mapping={mapping} setMapping={setMapping} />
        <Button className="mt-3" disabled={busy} onClick={upload}><FileUp size={16} aria-hidden /> Upload {count(Math.min(table.length - 1, 50_000))} leads</Button>
      </>}
      {msg && <p className={`${msg[1] ? 'text-success' : 'text-danger'} mt-2 mb-0`} role="status">{msg[0]}</p>}
    </div>
  );
}

/** CRMs often keep a short name from the website link instead of the campaign's own. */
function CampaignNames({ crm, onSaved }: { crm: CrmDto; onSaved: () => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<[string, boolean] | null>(null);
  if (!crm.names.length || !crm.campaigns.length) return null;
  const changed = crm.names.filter((n) => picked[n.name] !== undefined && picked[n.name] !== n.campaignId);
  const save = async () => {
    setBusy(true);
    try {
      await http.put('/crm/names', { names: changed.map((n) => ({ name: n.name, campaignId: picked[n.name] })) });
      setPicked({});
      setMsg(['Saved. Your numbers now follow these links.', true]);
      onSaved();
    } catch (e) { setMsg([errorText(e), false]); } finally { setBusy(false); }
  };
  return (
    <div className="mt-4">
      <h3>Link campaign names</h3>
      <p className="muted small">These names in your CRM are not the name of any campaign in your ad accounts. If one is really an ad campaign, choose which. Leave walk-ins, referrals and the like as they are. This also covers leads you already have, and does not change your CRM or your ads.</p>
      <div className="scroll">
        <table className="data stage-table">
          <thead><tr><th scope="col">Name in your CRM</th><th scope="col" className="num">Leads</th><th scope="col">Campaign</th></tr></thead>
          <tbody>{(all ? crm.names : crm.names.slice(0, 15)).map((n) => (
            <tr key={n.name}><th scope="row">{n.name}</th><td className="num">{count(n.leads)}</td>
              <td><select className="form-select form-select-sm" aria-label={`Campaign for ${n.name}`} value={picked[n.name] ?? n.campaignId} onChange={(e) => { setMsg(null); setPicked({ ...picked, [n.name]: e.target.value }); }}>
                <option value="">Not linked</option>
                {LIVE_NETWORKS.filter((id) => crm.campaigns.some((c) => c.network === id)).map((id) => (
                  <optgroup key={id} label={networkName(id)}>{crm.campaigns.filter((c) => c.network === id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
                ))}
              </select></td></tr>
          ))}</tbody>
        </table>
      </div>
      {crm.names.length > 15 && <button type="button" className="text-btn mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${crm.names.length} names`}</button>}
      <div className="set-save"><Button disabled={busy || !changed.length} onClick={save}>Save links</Button>{msg && <span className={msg[1] ? 'text-success' : 'text-danger'} role="status">{msg[0]}</span>}</div>
    </div>
  );
}

function Reasons({ crm, onSaved }: { crm: CrmDto; onSaved: () => void }) {
  const [groups, setGroups] = useState<Record<string, ReasonGroup>>(Object.fromEntries(crm.reasons.map((r) => [r.name, r.group])));
  const [msg, setMsg] = useState('');
  useEffect(() => setGroups(Object.fromEntries(crm.reasons.map((r) => [r.name, r.group]))), [crm.reasons]);
  const save = async () => {
    try { await http.put('/crm/reasons', { reasons: Object.entries(groups).map(([name, group]) => ({ name, group })) }); setMsg('Saved.'); onSaved(); } catch (e) { setMsg(errorText(e)); }
  };
  if (!crm.reasons.length) return null;
  return (
    <div className="mt-4">
      <h3>What each lost reason means</h3>
      <p className="muted small">Puppy sorts lost leads by whose part of the journey lost them. A lost stage that says why, like "Not eligible", counts as a reason too. Puppy guessed from the words.</p>
      <div className="scroll">
        <table className="data stage-table">
          <thead><tr><th scope="col">Reason in your CRM</th><th scope="col" className="num">Leads</th><th scope="col">Counts as</th></tr></thead>
          <tbody>{crm.reasons.map((r) => (
            <tr key={r.name}><th scope="row">{r.name}</th><td className="num">{count(r.leads)}</td>
              <td><select className="form-select form-select-sm" aria-label={`${r.name} counts as`} value={groups[r.name] ?? r.group} onChange={(e) => setGroups({ ...groups, [r.name]: e.target.value as ReasonGroup })}>
                {REASON_GROUPS.map((g) => <option key={g.id} value={g.id}>{g.label}: {g.hint}</option>)}
              </select></td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="set-save"><Button onClick={save}>Save reasons</Button>{msg && <span role="status">{msg}</span>}</div>
    </div>
  );
}

function Stages({ crm, onSaved }: { crm: CrmDto; onSaved: () => void }) {
  const [steps, setSteps] = useState<Record<string, FunnelStep>>(Object.fromEntries(crm.stages.map((s) => [s.name, s.step])));
  const [msg, setMsg] = useState('');
  useEffect(() => setSteps(Object.fromEntries(crm.stages.map((s) => [s.name, s.step]))), [crm.stages]);
  const save = async () => {
    try { await http.put('/crm/stages', { stages: Object.entries(steps).map(([name, step]) => ({ name, step })) }); setMsg('Saved.'); onSaved(); } catch (e) { setMsg(errorText(e)); }
  };
  if (!crm.stages.length) return null;
  return (
    <div className="mt-4">
      <h3>What each stage means</h3>
      <p className="muted small">Every CRM names its stages differently. Tell Puppy which ones mean a serious lead and which mean a paying customer. Puppy guessed from the names.</p>
      <div className="scroll">
        <table className="data stage-table">
          <thead><tr><th scope="col">Stage in your CRM</th><th scope="col" className="num">Leads</th><th scope="col">Counts as</th></tr></thead>
          <tbody>{crm.stages.map((s) => (
            <tr key={s.name}><th scope="row">{s.name}</th><td className="num">{count(s.leads)}</td>
              <td><select className="form-select form-select-sm" aria-label={`${s.name} counts as`} value={steps[s.name] ?? s.step} onChange={(e) => setSteps({ ...steps, [s.name]: e.target.value as FunnelStep })}>
                {FUNNEL_STEPS.map((f) => <option key={f.id} value={f.id}>{f.label}: {f.hint}</option>)}
              </select></td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="set-save"><Button onClick={save}>Save stages</Button>{msg && <span role="status">{msg}</span>}</div>
    </div>
  );
}

/** Header names that usually mean each call field. */
const CALL_LIKELY: Record<CallField, RegExp> = {
  id: /^(_?id|call.?id|call.?sid|uuid)$/i, at: /start|created|call.?(time|date|at)|^(time|date)$/i, transcript: /transcri|conversation|dialogue/i, recording: /record|audio|file|url|link/i,
  leadId: /lead.?id|lead$/i, counselor: /counsel|agent|caller|user|staff|owner/i, seconds: /duration|length|seconds|secs/i,
};
const guessCalls = (names: string[]): CallMapping =>
  Object.fromEntries(CALL_FIELDS.map((f) => [f.id, names.find((n) => CALL_LIKELY[f.id].test(n.split('.').pop()!)) ?? ''])) as CallMapping;

function CallsSetup() {
  const { data: c, error, reload } = useApi<CallsSetupDto>('/calls/setup');
  const [url, setUrl] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [mapping, setMapping] = useState<CallMapping>(EMPTY_CALL_MAPPING);
  const [minutes, setMinutes] = useState(1000);
  const [minSeconds, setMinSeconds] = useState(60);
  const [source, setSource] = useState<CallSource>('auto');
  const [test, setTest] = useState<CrmTestDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<[string, boolean] | null>(null);
  useEffect(() => {
    if (c && url === null) { setUrl(c.url); setPath(c.recordsPath); setMapping(c.mapping); setMinutes(c.monthlyMinutes); setMinSeconds(c.minSeconds); setSource(c.source); }
  }, [c, url]);
  if (!c || url === null) return <section className="panel">{error || 'Loading…'}</section>;
  const names = test?.fields.map((f) => f.name) ?? Object.values(c.mapping).filter(Boolean);
  const examples = Object.fromEntries((test?.fields ?? []).map((f) => [f.name, f.example]));
  const run = async () => {
    setBusy(true); setMsg(null);
    try {
      const t = (await http.post<CrmTestDto>('/calls/test', { url, recordsPath: path })).data;
      setTest(t);
      if (!Object.values(mapping).some(Boolean)) setMapping(guessCalls(t.fields.map((f) => f.name)));
    } catch (e) { setMsg([errorText(e), false]); setTest(null); } finally { setBusy(false); }
  };
  const save = async (off = false) => {
    setBusy(true); setMsg(null);
    try {
      await http.put('/calls/setup', { url: off ? '' : url, recordsPath: path, mapping, source, monthlyMinutes: minutes, minSeconds });
      if (off) setUrl('');
      setMsg([off ? 'Call analysis is off.' : 'Saved. Puppy reads the calls now, and then every hour.', true]); void reload();
    } catch (e) { setMsg([errorText(e), false]); } finally { setBusy(false); }
  };
  const both = !!mapping.transcript && !!mapping.recording;
  const rate = mapping.transcript && (source === 'auto' || !mapping.recording) ? REVIEW_RATE.transcript : REVIEW_RATE.recording;
  return (
    <section className="panel" aria-label="Call recordings">
      <div className="panel-head"><h2 className="h-icon"><Headphones size={18} aria-hidden /> Call recordings</h2>{c.url && <span className="pill good">On</span>}</div>
      <p className="muted">Give Puppy the address in your CRM that lists recorded calls, with each call's transcript, a link to its recording, or both. Puppy uses the same key as your leads. Claude reviews each new call from the CRM's transcript; when there is none, Sarvam first turns the recording into text. Puppy keeps only the review: never the recording or the words said.</p>
      {!c.aiReady && <p className="alert alert-warning">The Anthropic key is not set up yet. Ask the person who runs Puppy to add it on the Setup page. Calls wait until then.</p>}
      {c.aiReady && !c.speechReady && mapping.recording && <p className="alert alert-info">Sarvam is not set up, so calls with only a recording wait. Calls with a transcript are reviewed. Ask the person who runs Puppy to add the Sarvam key on the Setup page.</p>}
      {c.url && (
        <div className="crm-status">
          <span><b>{count(c.counts.done)}</b> reviewed · <b>{count(c.counts.waiting + c.counts.sent)}</b> waiting · {count(c.counts.skipped)} skipped as too short or too old{c.counts.failed ? ` · ${count(c.counts.failed)} could not be reviewed` : ''} · <b>{count(c.minutesThisMonth)}</b> of {count(c.monthlyMinutes)} minutes used this month{c.lastReadAt ? ` · read ${ago(c.lastReadAt)}` : ''}</span>
          <span className="controls"><Button size="sm" variant="outline-secondary" onClick={async () => { try { await http.post('/calls/read'); setMsg(['Puppy is reading the calls now.', true]); } catch (e) { setMsg([errorText(e), false]); } }}><RefreshCw size={15} aria-hidden /> Read again</Button></span>
        </div>
      )}
      {c.lastError && <p className="alert alert-warning">{c.lastError}</p>}
      <div className="set-grid">
        <label className="wide">Calls web address<input className="form-control" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://crm.yourcompany.com/api/calls?from={from}&to={to}" /></label>
        <label>Where the list sits <small className="muted">(optional)</small><input className="form-control" value={path} onChange={(e) => setPath(e.target.value)} placeholder="For example: data or data.calls" /></label>
        <label>Most minutes to review each month
          <input className="form-control" type="number" min={0} step={100} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
          <small className="muted">About ₹{count(Math.round(minutes * rate))} a month at most: about ₹{REVIEW_RATE.transcript} a minute from a transcript, ₹{REVIEW_RATE.recording} from a recording. Newest calls go first.</small>
        </label>
        <label>Skip calls shorter than (seconds)
          <input className="form-control" type="number" min={0} max={600} value={minSeconds} onChange={(e) => setMinSeconds(Number(e.target.value))} />
          <small className="muted">Short calls are usually no answer or a wrong number.</small>
        </label>
      </div>
      <Button variant="outline-secondary" className="mt-3" disabled={busy || url.length < 10} onClick={run}><Webhook size={16} aria-hidden /> Test the address</Button>
      {test && <p className="text-success mt-2 mb-0" role="status"><Check size={16} aria-hidden /> Found {count(test.count)} calls with {test.fields.length} fields. Now match the fields.</p>}
      {names.length > 0 && <>
        <h3 className="mt-3">Match your fields</h3>
        <p className="muted small">Puppy keeps only these fields. Student names and phone numbers are never read into Puppy.</p>
        <div className="map-grid">
          {CALL_FIELDS.map((f) => (
            <label key={f.id}><span>{f.label}{f.need ? '' : <small className="muted"> (optional)</small>}</span>
              <select className="form-select" value={mapping[f.id]} onChange={(e) => setMapping({ ...mapping, [f.id]: e.target.value })}>
                <option value="">{f.need ? 'Pick a field' : 'Not in my CRM'}</option>
                {names.map((n) => <option key={n} value={n}>{n}{examples[n] ? ` (e.g. ${examples[n]})` : ''}</option>)}
              </select>
              <small className="muted">{f.hint}</small>
            </label>
          ))}
        </div>
      </>}
      {both && (
        <fieldset className="mt-3"><legend>When a call has both a transcript and a recording, use</legend>
          <div className="set-checks">{CALL_SOURCES.map((o) => (
            <label key={o.id} className="check"><input type="radio" name="call-source" checked={source === o.id} onChange={() => setSource(o.id)} /> <span><b>{o.label}</b><small className="muted">{o.hint}</small></span></label>
          ))}</div>
        </fieldset>
      )}
      <div className="set-save">
        <Button disabled={busy || !url || !names.length} onClick={() => save()}>Save and read calls</Button>
        {c.url && <Button variant="outline-secondary" disabled={busy} onClick={() => save(true)}>Turn off</Button>}
        {msg && <span className={msg[1] ? 'text-success' : 'text-danger'} role="status">{msg[0]}</span>}
      </div>
      <p className="note">Tell students that calls are recorded, and that recordings are reviewed by software to improve counselling.</p>
    </section>
  );
}

function CrmSetup() {
  const { data: crm, error, reload } = useApi<CrmDto>('/crm');
  const [picked, setPicked] = useState<CrmProvider | null>(null);
  usePolling(!!crm?.syncing, reload, 4000);
  useEffect(() => { if (crm && !picked) setPicked(crm.provider); }, [crm, picked]);
  if (!crm) return <section className="panel">{error || 'Loading…'}</section>;
  const remove = async () => {
    if (!window.confirm('Remove the CRM connection? Puppy deletes the leads it kept. Your CRM is not touched.')) return;
    try { await http.delete('/crm'); setPicked(null); void reload(); } catch (e) { window.alert(errorText(e)); }
  };
  const syncNow = async () => { try { await http.post('/crm/sync'); void reload(); } catch (e) { window.alert(errorText(e)); } };
  const current = CRM_CHOICES.find((c) => c.id === crm.provider);
  return (
    <section className="panel" aria-label="CRM">
      <div className="panel-head">
        <h2>Your CRM</h2>
        {current && <span className="pill good">{current.name}</span>}
      </div>
      <p className="muted">Puppy reads which campaign each lead came from and how far it got, so it can tell which ads bring customers, not just leads. It only reads; it never changes your CRM.</p>
      {crm.provider && (
        <div className="crm-status">
          <span><b>{count(crm.leads)}</b> leads kept · <b>{count(crm.matched)}</b> matched to your ad campaigns{crm.lastSyncAt ? ` · updated ${ago(crm.lastSyncAt)}` : ''}{crm.syncing ? ' · reading now…' : ''}</span>
          <span className="controls">
            {crm.provider === 'custom_api' && <Button size="sm" variant="outline-secondary" disabled={crm.syncing} onClick={syncNow}><RefreshCw size={15} aria-hidden /> Read again</Button>}
            <Button size="sm" variant="outline-secondary" onClick={remove}><Trash2 size={15} aria-hidden /> Remove</Button>
          </span>
        </div>
      )}
      {crm.lastError && <p className="alert alert-warning">{crm.lastError}</p>}
      {crm.provider && crm.leads > 0 && crm.matched === 0 && <p className="alert alert-warning">None of the leads match a campaign in your ad accounts. Check that the campaign field holds the campaign's name or ID exactly as in the ad network{crm.names.length > 0 && crm.campaigns.length > 0 ? ', or link the names below' : ''}.</p>}
      <div className="crm-choices" role="radiogroup" aria-label="Which CRM">
        {CRM_CHOICES.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={picked === c.id} disabled={!c.ready} onClick={() => setPicked(c.id)} className="crm-choice">
            <b>{c.name}</b><small>{c.about}</small>{!c.ready && <span className="pill quiet"><Lock size={12} aria-hidden /> Coming soon</span>}
          </button>
        ))}
      </div>
      {picked && picked !== crm.provider && crm.provider && <p className="alert alert-info mt-3">Saving a different CRM replaces the {count(crm.leads)} leads Puppy keeps from {current?.name}.</p>}
      {picked === 'custom_api' && <CustomApi crm={crm} onSaved={reload} />}
      {picked === 'csv' && <CsvUpload crm={crm} onSaved={reload} />}
      {crm.provider && <CampaignNames crm={crm} onSaved={reload} />}
      {crm.provider && <Stages crm={crm} onSaved={reload} />}
      {crm.provider && <Reasons crm={crm} onSaved={reload} />}
    </section>
  );
}

function CrmAndCalls() {
  const { data: crm } = useApi<CrmDto>('/crm');
  return <><CrmSetup />{crm?.provider === 'custom_api' && <CallsSetup />}</>;
}

export function PerformanceSettingsPage({ canCreate }: { canCreate: boolean }) {
  const { data, error, reload } = useApi<PerformanceDto>('/performance');
  const planning = useApi<PlanningDto>('/performance/planning');
  return (
    <div className="page">
      <header className="page-head">
        <div><Link to="/performance" className="back-link"><ArrowLeft size={16} aria-hidden /> Performance</Link><h1>Performance settings</h1><p className="muted">Set the budget ceiling and alerts, your products, the numbers plans start from, and your CRM.</p></div>
      </header>
      {data ? <Settings data={data} canCreate={canCreate} onSaved={reload} /> : <div className="panel">{error || 'Loading…'}</div>}
      {planning.data ? <>
        <ProductsPanel data={planning.data} reload={planning.reload} />
        <PlanningPanel data={planning.data} onSaved={() => planning.reload()} />
      </> : <div className="panel perf-settings">{planning.error || 'Loading…'}</div>}
      <CrmAndCalls />
    </div>
  );
}
