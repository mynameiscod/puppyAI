import { CATEGORY_LABELS, connectsWithKey, INDIA_LABELS, networkName, REGION_LABELS, type Category, type ConnectionDto, type NetworkDto, type Region } from '@puppy/shared';
import { ArrowRight, ArrowUpRight, KeyRound, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { Link, useSearchParams } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { ago } from '../lib/format';

const PROBLEMS: Record<string, string> = {
  cancelled: 'Sign-in was cancelled, so nothing was connected.',
  expired: 'That sign-in link was no longer valid. Start again from the network below.',
  permission: 'Puppy was not given permission to read ads. Connect again and leave the ads permission ticked.',
  publish_cancelled: 'Ad creation was not turned on. Your connection still works as before.',
  publish_permission: 'Ad creation is still off, because Meta did not give Puppy every permission it needs. Try again and leave the ads and Pages permissions ticked.',
  other_login: 'You signed in to Facebook as a different person, so nothing was changed. Try again with the login shown on the connection.',
  failed: 'The network did not complete the sign-in. Try again. If it keeps failing, contact Puppy support.',
};

export function NetworksPage({ owner, admin, canCreate }: { owner: boolean; admin: boolean; canCreate: boolean }) {
  const networks = useApi<NetworkDto[]>('/networks');
  const connections = useApi<ConnectionDto[]>('/connections');
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState('');
  const [region, setRegion] = useState<Region | 'all'>('all');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [indiaOnly, setIndiaOnly] = useState(true);
  const [picked, setPicked] = useState<NetworkDto | null>(null);
  const [allowing, setAllowing] = useState<{ c: ConnectionDto; what: 'publish' | 'control' } | null>(null);
  const [removing, setRemoving] = useState<ConnectionDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');

  const links = connections.data ?? [];
  usePolling(links.some((c) => c.accounts.some((a) => a.syncState === 'queued' || a.syncState === 'syncing')), connections.reload);

  const all = networks.data ?? [];
  // Region counts follow the other filters, so a number always matches what a click will show.
  const matching = useMemo(() => {
    const q = text.trim().toLowerCase();
    return all.filter((n) => (!q || `${n.name} ${n.blurb} ${CATEGORY_LABELS[n.category]} ${REGION_LABELS[n.region]}`.toLowerCase().includes(q))
      && (category === 'all' || n.category === category) && (!indiaOnly || n.india !== 'unavailable'));
  }, [all, text, category, indiaOnly]);
  const shown = matching.filter((n) => region === 'all' || n.region === region);
  const live = shown.filter((n) => n.status === 'live');
  const later = shown.filter((n) => n.status !== 'live');
  const regions = (Object.keys(REGION_LABELS) as Region[]).map((r) => [r, matching.filter((n) => n.region === r).length] as const);

  const connect = async (id: string) => {
    setBusy(true);
    setOpening(id);
    setError('');
    try {
      window.location.assign((await http.post<{ url: string }>(`/connections/${id}/start`)).data.url);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setOpening('');
    }
  };
  const turnOnAdCreation = async (connectionId: string) => {
    setBusy(true);
    setError('');
    try {
      window.location.assign((await http.post<{ url: string }>('/connections/meta/publish/start', { connectionId })).data.url);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try { await run(); setRemoving(null); setAllowing(null); await connections.reload(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const addKey = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await http.post(`/connections/${id}/key`, { key: key.trim() });
      setKey('');
      setPicked(null);
      await connections.reload();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const openKey = (id: string) => { setError(''); setKey(''); setPicked(all.find((n) => n.id === id) ?? null); };
  const problem = PROBLEMS[params.get('problem') ?? ''];
  const reset = () => { setText(''); setRegion('all'); setCategory('all'); setIndiaOnly(false); };

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Ad networks</h1><p className="muted">Connect the accounts you already advertise with. Puppy only reads, unless you turn on ad creation, or pause and restart for ChatGPT Ads.</p></div>
      </header>
      {problem && <div className="alert alert-warning alert-dismissible" role="alert">{problem}<button className="btn-close" aria-label="Dismiss" onClick={() => setParams({}, { replace: true })} /></div>}
      {error && !picked && !removing && !allowing && <div className="alert alert-danger" role="alert">{error}</div>}

      {links.length > 0 && (
        <section aria-labelledby="yours">
          <h2 id="yours" className="section-title">Your connections</h2>
          <div className="conn-list">
            {links.map((c) => (
              <article key={c.id} className="panel conn">
                <Logo id={c.network} name={networkName(c.network)} />
                <div className="conn-main">
                  <strong>{networkName(c.network)}</strong>
                  <span className="muted">{c.isDemo ? 'Sample data, not a real account' : c.login}</span>
                  <ul>
                    {c.accounts.map((a) => (
                      <li key={a.id}><span>{a.name}</span><small className={a.syncState === 'error' ? 'bad' : 'muted'}>
                        {a.syncState === 'error' ? a.syncError : a.syncState === 'ok' ? `Updated ${ago(a.lastSyncedAt)}` : 'Reading the last 90 days…'}
                      </small></li>
                    ))}
                  </ul>
                </div>
                <div className="conn-side">
                  <span className={`pill ${c.isDemo ? 'quiet' : c.status === 'connected' ? 'good' : 'warn'}`}>{c.isDemo ? 'Sample' : c.status === 'connected' ? 'Connected' : c.status === 'needs_reconnect' ? 'Reconnect needed' : 'Choose accounts'}</span>
                  {c.canPublish && c.status !== 'needs_reconnect' && <span className="pill good">{c.network === 'openai' ? 'Creating and editing on' : 'Ad creation on'}</span>}
                  {c.canControl && c.status !== 'needs_reconnect' && <span className="pill good">Pause and restart on</span>}
                  {owner && <div className="d-flex gap-2 flex-wrap justify-content-end">
                    {!c.isDemo && c.status === 'needs_reconnect' && <Button size="sm" disabled={busy} onClick={() => (connectsWithKey(c.network) ? openKey(c.network) : void connect(c.network))}><RefreshCw size={15} /> {connectsWithKey(c.network) ? 'Add a new key' : 'Reconnect'}</Button>}
                    {!c.isDemo && c.status !== 'needs_reconnect' && <Link className="btn btn-sm btn-outline-secondary" to={`/connections/${c.id}/accounts`}>Choose accounts</Link>}
                    {canCreate && c.network === 'meta' && !c.isDemo && !c.canPublish && c.status !== 'needs_reconnect' && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => turnOnAdCreation(c.id)}>Turn on ad creation</Button>}
                    {connectsWithKey(c.network) && !c.isDemo && c.status !== 'needs_reconnect' && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => openKey(c.network)}>Replace key</Button>}
                    {canCreate && c.network === 'openai' && !c.isDemo && !c.canPublish && c.status !== 'needs_reconnect' && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => { setError(''); setAllowing({ c, what: 'publish' }); }}>Turn on creating and editing</Button>}
                    {c.network === 'openai' && c.canPublish && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => act(() => http.post('/connections/openai/publish', { connectionId: c.id, on: false }))}>Turn off creating and editing</Button>}
                    {canCreate && c.network === 'openai' && !c.isDemo && !c.canControl && c.status !== 'needs_reconnect' && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => { setError(''); setAllowing({ c, what: 'control' }); }}>Turn on pause and restart</Button>}
                    {c.canControl && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => act(() => http.post('/connections/openai/control', { connectionId: c.id, on: false }))}>Turn off pause and restart</Button>}
                    {c.isDemo
                      ? <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => act(() => http.delete('/demo'))}>Clear sample data</Button>
                      : <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => setRemoving(c)}>Disconnect</Button>}
                  </div>}
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="directory">
        <h2 id="directory" className="section-title">Network directory</h2>
        <div className="finder">
          <label className="search"><Search size={18} aria-hidden /><span className="visually-hidden">Search networks</span><input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search by name or type" type="search" /></label>
          <select className="form-select" aria-label="Type of network" value={category} onChange={(e) => setCategory(e.target.value as Category | 'all')}>
            <option value="all">All types</option>
            {(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
          <label className="form-check form-switch m-0"><input className="form-check-input" type="checkbox" role="switch" checked={indiaOnly} onChange={(e) => { setIndiaOnly(e.target.checked); setRegion('all'); }} /><span className="form-check-label">Usable in India</span></label>
        </div>
        <div className="regions" role="group" aria-label="Region">
          <button aria-pressed={region === 'all'} onClick={() => setRegion('all')}>All regions <b>{matching.length}</b></button>
          {regions.filter(([r, n]) => n > 0 || r === region).map(([r, n]) => <button key={r} aria-pressed={region === r} onClick={() => setRegion(r)}>{REGION_LABELS[r]} <b>{n}</b></button>)}
        </div>

        {networks.error && <div className="alert alert-danger">{networks.error} <button className="btn btn-link p-0" onClick={networks.reload}>Try again</button></div>}
        {networks.data && !shown.length && <div className="panel empty"><p>No network matches these filters.</p><Button variant="outline-secondary" onClick={reset}>Show all networks</Button></div>}

        {live.length > 0 && <div className="live-grid">
          {live.map((n) => {
            const mine = links.filter((c) => c.network === n.id && !c.isDemo).length;
            return (
              <button key={n.id} className="live-card" disabled={busy} onClick={() => { setError(''); setKey(''); if (owner && n.configured && !connectsWithKey(n.id)) void connect(n.id); else setPicked(n); }}>
                <Logo id={n.id} name={n.name} size={60} />
                <span className="live-text"><strong>{n.name}</strong><span>{n.blurb}</span></span>
                <span className="live-cta">{opening === n.id ? `Opening ${n.name.split(' ')[0]}…` : mine ? <><Plus size={17} /> Add another login</> : <>Connect {n.name.split(' ')[0]} <ArrowRight size={17} /></>}</span>
              </button>
            );
          })}
        </div>}
        {live.length > 0 && <p className="safe"><ShieldCheck size={19} aria-hidden /><span>For Meta and Google you sign in on their own page, so Puppy never sees your password. For ChatGPT Ads you paste a key. Puppy changes nothing with these. Creating ads on Meta and ChatGPT, and changing ones that run, are extra steps that you turn on yourself. Google’s page says “manage” because it has only one ads permission.</span></p>}

        {later.length > 0 && <>
          <h3 className="sub-title">Not connectable yet</h3>
          <div className="net-grid">
            {later.map((n) => (
              <button key={n.id} className="net-card" onClick={() => { setError(''); setPicked(n); }}>
                <Logo id={n.id} name={n.name} size={40} />
                <span className="net-text"><strong>{n.name}</strong><small>{CATEGORY_LABELS[n.category]}{n.status === 'next' ? ', up next' : ''}</small></span>
              </button>
            ))}
          </div>
        </>}
        <p className="muted small mt-4">A hand-picked directory of {all.length || '…'} networks, reviewed December 2026. It is not every network in existence. Logos belong to their owners.</p>
      </section>

      <Modal show={!!picked} onHide={() => !busy && setPicked(null)} centered aria-labelledby="net-title">
        {picked && <>
          <Modal.Header closeButton><div className="d-flex align-items-center gap-3"><Logo id={picked.id} name={picked.name} size={48} /><div><Modal.Title id="net-title">{picked.name}</Modal.Title><span className="muted">{CATEGORY_LABELS[picked.category]}, {REGION_LABELS[picked.region]}</span></div></div></Modal.Header>
          <Modal.Body>
            <p>{picked.blurb}.</p>
            <p><span className={`pill ${picked.india === 'strong' || picked.india === 'available' ? 'good' : 'quiet'}`}>{INDIA_LABELS[picked.india]}</span></p>
            {picked.status !== 'live' && <p className="muted mb-0">{picked.status === 'next' ? 'This connector is next in line after Meta and Google.' : 'Puppy cannot connect to this network yet.'}</p>}
            {picked.status === 'live' && !picked.configured && <>
              <p>{picked.name} sign-in is not available yet. When it opens, connecting will only take your {picked.name.split(' ')[0]} email and password.</p>
              {admin && <p><Link className="btn btn-primary" to="/setup">Set up {picked.name.split(' ')[0]} sign-in</Link></p>}
              {!admin && picked.missingKeys.length > 0 && <details className="tech"><summary>Setup details for your developer</summary>
                <p className="mt-2 mb-0">Add {picked.missingKeys.map((k, i) => <span key={k}>{i > 0 && ', '}<code>{k}</code></span>)} to the <code>.env</code> file and restart. Steps are in <code>docs/CONNECT-ACCOUNTS.md</code>.</p>
              </details>}
            </>}
            {picked.status === 'live' && picked.configured && connectsWithKey(picked.id) && owner && <form className="key-form" onSubmit={(e) => { e.preventDefault(); void addKey(picked.id); }}>
              <p>{picked.name} connects with a key instead of a sign-in. It takes two minutes:</p>
              <ol>
                <li>Open <a href="https://ads.openai.com/settings" target="_blank" rel="noreferrer">ChatGPT Ads Manager settings <ArrowUpRight size={14} /></a>.</li>
                <li>Create a new API key. If asked what it may do, <b>read-only</b> is enough to see your numbers.{canCreate && ' To create, edit, pause and restart ads from Puppy, choose one that can manage ads.'}</li>
                <li>Copy the key and paste it below.</li>
              </ol>
              <label className="form-label" htmlFor="ads-key">API key</label>
              <input id="ads-key" className="form-control" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the key here" />
              <p className="muted small mt-2 mb-0"><ShieldCheck size={14} aria-hidden /> Puppy stores the key locked and never shows it again. One key covers one ad account; add another key for each extra account.</p>
              <Button type="submit" className="mt-3" disabled={busy || key.trim().length < 20}><KeyRound size={16} /> {busy ? 'Checking the key…' : `Connect ${picked.name}`}</Button>
            </form>}
            {picked.status === 'live' && picked.configured && !(connectsWithKey(picked.id) && owner) && <p className="mb-0">Ask the workspace owner to connect this.</p>}
            {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
          </Modal.Body>
          <Modal.Footer>
            <a className="btn btn-outline-secondary" href={picked.site} target="_blank" rel="noreferrer">Visit website <ArrowUpRight size={16} /></a>
          </Modal.Footer>
        </>}
      </Modal>

      <Modal show={!!allowing} onHide={() => !busy && setAllowing(null)} centered aria-labelledby="allow-title">
        {allowing && <>
          <Modal.Header closeButton><Modal.Title id="allow-title">Turn on {allowing.what === 'publish' ? 'creating and editing' : 'pause and restart'}?</Modal.Title></Modal.Header>
          <Modal.Body>
            {allowing.what === 'publish' ? <>
              <p>Puppy can then create ads in <b>{allowing.c.login}</b>, and change its campaigns, ad groups and ads, including ones made outside Puppy: their names, budgets, places, topics, bids, text and pictures. It can also pause and restart them.</p>
              <p>Every new ad is created paused, after you approve it. Puppy changes something only when you ask it to. OpenAI charges you directly for what runs.</p>
            </> : <p>You can then pause and restart the campaigns, ad groups and ads in <b>{allowing.c.login}</b> from Puppy’s Ads page. Puppy changes one only when you ask it to.</p>}
            <p className="mb-0 muted">This needs a key that can manage ads. If the one you gave Puppy is read-only, use Replace key first.</p>
            {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline-secondary" disabled={busy} onClick={() => setAllowing(null)}>Not now</Button>
            <Button disabled={busy} onClick={() => act(() => http.post(`/connections/openai/${allowing.what}`, { connectionId: allowing.c.id, on: true }))}>Turn on</Button>
          </Modal.Footer>
        </>}
      </Modal>

      <Modal show={!!removing} onHide={() => !busy && setRemoving(null)} centered aria-labelledby="rm-title">
        {removing && <>
          <Modal.Header closeButton><Modal.Title id="rm-title">Disconnect {networkName(removing.network)}?</Modal.Title></Modal.Header>
          <Modal.Body>
            <p>This deletes Puppy’s access key and the stored numbers for {removing.accounts.length === 1 ? 'this account' : `these ${removing.accounts.length} accounts`}. Your ads keep running.</p>
            <p className="mb-0 muted">{connectsWithKey(removing.network)
              ? 'The key still exists in ChatGPT Ads Manager. Delete it there too under Settings, API keys.'
              : `Puppy will still be listed under connected apps in your ${removing.network === 'meta' ? 'Facebook' : 'Google'} settings. Remove it there too if no other tool of yours uses the same app.`}</p>
            {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="outline-secondary" disabled={busy} onClick={() => setRemoving(null)}>Keep it</Button>
            <Button variant="danger" disabled={busy} onClick={() => act(() => http.delete(`/connections/${removing.id}`))}>Disconnect</Button>
          </Modal.Footer>
        </>}
      </Modal>
    </div>
  );
}
