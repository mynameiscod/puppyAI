import { networkName, type AvailableAccountsDto } from '@puppy/shared';
import { RefreshCw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { errorText, http, useApi } from '../lib/api';

export function AccountsPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<AvailableAccountsDto>(`/connections/${id}/available`);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    if (!data) return;
    const before = data.accounts.filter((a) => a.selected);
    // First visit: start with every working account ticked, so most people only press the button.
    setChosen(new Set((before.length ? before : data.accounts.filter((a) => a.health === 'active')).map((a) => a.externalId)));
  }, [data]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed('');
    try { await work(); } catch (e) { setFailed(errorText(e)); } finally { setBusy(false); }
  };
  const toggle = (key: string) => setChosen((s) => { const next = new Set(s); if (!next.delete(key)) next.add(key); return next; });
  const removed = data?.accounts.filter((a) => a.selected && !chosen.has(a.externalId)).length ?? 0;
  const q = text.trim().toLowerCase();
  const shown = data?.accounts.filter((a) => !q || `${a.name} ${a.externalId}`.toLowerCase().includes(q)) ?? [];
  const name = data ? networkName(data.network) : '';

  return (
    <div className="page narrow">
      <header className="page-head">
        <div className="d-flex gap-3 align-items-center">
          {data && <Logo id={data.network} name={name} size={56} />}
          <div><h1>Choose ad accounts</h1><p className="muted">{data ? `Untick any ${name} account you do not want on your dashboard.` : 'Asking the network for your accounts…'}</p></div>
        </div>
        {data && <Button variant="outline-secondary" disabled={busy} onClick={() => run(async () => { await http.get(`/connections/${id}/available?refresh=1`); await reload(); })}><RefreshCw size={16} /> Refresh list</Button>}
      </header>
      {loading && !data && <div className="panel empty"><div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div></div>}
      {error && !data && <div className="panel empty"><p>{error}</p><div className="d-flex gap-2"><Button onClick={reload}>Try again</Button><Link className="btn btn-outline-secondary" to="/networks">Back to networks</Link></div></div>}
      {data && <>
        {data.warnings.length > 0 && <div className="alert alert-warning"><b>Some accounts could not be read</b><ul className="mb-0">{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
        {data.accounts.length === 0
          ? <div className="panel empty"><p>This login has no ad accounts. Sign in with the login you use to manage your ads.</p><Link className="btn btn-primary" to="/networks">Back to networks</Link></div>
          : <>
            {data.accounts.length > 8 && <label className="search mb-3"><Search size={18} aria-hidden /><span className="visually-hidden">Search accounts</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name or ID" /></label>}
            <div className="pick-list" role="group" aria-label="Ad accounts">
              {shown.map((a) => (
                <label key={a.externalId} className={`pick ${chosen.has(a.externalId) ? 'on' : ''}`}>
                  <input type="checkbox" className="form-check-input" checked={chosen.has(a.externalId)} onChange={() => toggle(a.externalId)} />
                  <span className="pick-main"><strong>{a.name}</strong><small className="muted">ID {a.externalId}, {a.currency}, {a.timezone}</small></span>
                  <span className={`pill ${a.health === 'active' ? 'good' : a.health === 'problem' ? 'warn' : 'quiet'}`}>{a.healthNote}</span>
                </label>
              ))}
              {!shown.length && <p className="muted p-3 m-0">No account matches that search.</p>}
            </div>
            {failed && <div className="alert alert-danger mt-3" role="alert">{failed}</div>}
            {removed > 0 && <div className="alert alert-warning mt-3 mb-0">{removed === 1 ? 'One account' : `${removed} accounts`} will be taken off the dashboard and the stored numbers deleted.</div>}
            <div className="save-bar">
              <span>{chosen.size} of {data.accounts.length} chosen</span>
              <Button size="lg" disabled={!chosen.size || busy} onClick={() => run(async () => { await http.put(`/connections/${id}/accounts`, { externalIds: [...chosen] }); navigate('/'); })}>{busy ? 'Saving…' : 'Show on dashboard'}</Button>
            </div>
          </>}
      </>}
    </div>
  );
}
