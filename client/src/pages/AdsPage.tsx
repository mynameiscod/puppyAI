import { networkName, type AdRow, type AdsDto, type AdsetRow } from '@puppy/shared';
import { AlertTriangle, ArrowDown, ArrowRight, ArrowUp, CircleCheck, Download, Eye, Grid2x2, List, Play, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link, useSearchParams } from 'react-router-dom';
import { AccountFilter } from '../components/AccountFilter';
import { ControlButton, ControlDialog, type ControlTarget } from '../components/AdControl';
import { EditButton, EditDialog, type EditTarget } from '../components/AdEdit';
import { AdPreview } from '../components/AdPreview';
import { CostChart, PROVEN } from '../components/CostChart';
import { Logo } from '../components/Logo';
import { useApi, usePolling } from '../lib/api';
import { downloadCsv } from '../lib/csv';
import { count, money, percent, readable, shortDate } from '../lib/format';

type Numbers = Pick<AdRow, 'spend' | 'impressions' | 'clicks' | 'ctr' | 'results' | 'costPerResult'>;
type SortKey = 'name' | keyof Numbers | 'ads';
type Sort = { key: SortKey; down: boolean };
type Badge = { tone: 'good' | 'warn'; text: string };

function sortRows<T extends Numbers & { name: string }>(rows: T[], sort: Sort): T[] {
  return [...rows].sort((a, b) => {
    const x = (a as Record<string, unknown>)[sort.key] as string | number | null;
    const y = (b as Record<string, unknown>)[sort.key] as string | number | null;
    // A missing value goes last in both directions, so it never looks like the cheapest.
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)) * (sort.down ? -1 : 1);
  });
}

function Head({ cols, sort, onSort }: { cols: [SortKey, string][]; sort: Sort; onSort: (s: Sort) => void }) {
  return (
    <thead><tr>{cols.map(([key, label]) => (
      <th key={key} className={key === 'name' ? '' : 'num'} aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}>
        <button onClick={() => onSort({ key, down: sort.key === key ? !sort.down : key !== 'name' && key !== 'costPerResult' })}>{label}{sort.key === key && (sort.down ? <ArrowDown size={13} aria-hidden /> : <ArrowUp size={13} aria-hidden />)}</button>
      </th>
    ))}</tr></thead>
  );
}

function Picture({ ad, small }: { ad: AdRow; small?: boolean }) {
  const [broken, setBroken] = useState(false);
  if (ad.image && !broken) return <img src={ad.image} alt="" loading="lazy" onError={() => setBroken(true)} />;
  if (small) return <span className="pic-none" aria-hidden>{ad.kind === 'text' ? 'Aa' : ''}</span>;
  return (
    <div className="text-ad">
      {ad.kind === 'text' || ad.title || ad.body ? <><b>{ad.title || ad.name}</b>{ad.body && <p>{ad.body}</p>}</> : <p className="muted">No picture available for this ad.</p>}
    </div>
  );
}

function AdCard({ ad, label, currency, badge, onPreview, onControl, onEdit }: { ad: AdRow; label: string; currency: string; badge?: Badge; onPreview: (ad: AdRow) => void; onControl?: (t: ControlTarget) => void; onEdit?: (t: EditTarget) => void }) {
  const Icon = badge?.tone === 'good' ? CircleCheck : AlertTriangle;
  return (
    <article className="ad-card">
      <div className="ad-pic">
        <Picture ad={ad} />
        {ad.kind === 'video' && <span className="ad-tag"><Play size={13} aria-hidden /> Video</span>}
        {ad.canPreview && (ad.kind === 'video'
          ? <button className="play-btn" onClick={() => onPreview(ad)} aria-label={`Play ${ad.name}`}><Play size={30} aria-hidden /></button>
          : <button className="preview-btn" onClick={() => onPreview(ad)}><Eye size={15} aria-hidden /> Preview</button>)}
        {badge && <span className={`ad-badge ${badge.tone}`}><Icon size={14} aria-hidden /> {badge.text}</span>}
      </div>
      <div className="ad-body">
        <strong className="ad-name" title={ad.name}>{ad.name}</strong>
        <small className="muted ad-where" title={`${ad.campaign} › ${ad.adset}`}><i className={`dot ${ad.running ? 'on' : ''}`} />{readable(ad.status)} · {ad.adset}</small>
        <dl className="ad-nums">
          <div><dt>{label[0]!.toUpperCase() + label.slice(1)}s</dt><dd>{count(ad.results)}</dd></div>
          <div><dt>Cost each</dt><dd>{money(ad.costPerResult, currency)}</dd></div>
          <div><dt>Spend</dt><dd>{money(ad.spend, currency)}</dd></div>
          <div><dt>Click rate</dt><dd>{percent(ad.ctr)}</dd></div>
        </dl>
        {ad.results > 0 && ad.results < PROVEN && <small className="muted">Fewer than {PROVEN} {label}s, too early to judge</small>}
        {onControl && <span className="ad-tools"><ControlButton network={ad.network} level="ad" item={ad} onOpen={onControl} />{onEdit && <EditButton network={ad.network} level="ad" item={ad} onOpen={onEdit} />}</span>}
      </div>
    </article>
  );
}

const AD_COLS = (label: string): [SortKey, string][] => [['name', 'Ad'], ['spend', 'Spend'], ['impressions', 'Views'], ['clicks', 'Clicks'], ['ctr', 'Click rate'], ['results', label], ['costPerResult', 'Cost each']];
const SORTS: [SortKey, boolean, string][] = [['results', true, 'Most results'], ['costPerResult', false, 'Lowest cost each'], ['spend', true, 'Most spend'], ['ctr', true, 'Highest click rate']];

export function AdsPage({ canCreate }: { canCreate: boolean }) {
  const [params, setParams] = useSearchParams();
  const [days, setDays] = useState(30);
  const [currency, setCurrency] = useState('');
  const [accounts, setAccounts] = useState<string[]>([]);
  const [focus, setFocus] = useState<string | null>(null);
  const [view, setView] = useState<'ads' | 'sets'>('ads');
  const [layout, setLayout] = useState<'grid' | 'table'>('grid');
  const [tab, setTab] = useState<'all' | 'on' | 'off'>('all');
  const [text, setText] = useState('');
  const [adSort, setAdSort] = useState<Sort>({ key: 'results', down: true });
  const [setSort, setSetSort] = useState<Sort>({ key: 'spend', down: true });
  const [all, setAll] = useState(false);
  const [previewing, setPreviewing] = useState<AdRow | null>(null);
  const [target, setTarget] = useState<ControlTarget | null>(null);
  const [editing, setEditing] = useState<EditTarget | null>(null);
  const [done, setDone] = useState('');
  const onControl = canCreate ? (t: ControlTarget) => { setDone(''); setTarget(t); } : undefined;
  const { data: d, error, loading, reload } = useApi<AdsDto>(`/ads?days=${days}${currency ? `&currency=${currency}` : ''}${accounts.length ? `&accounts=${accounts.join(',')}` : ''}`);
  usePolling(!!d?.syncing, reload);
  const campaign = params.get('campaign') ?? '';
  const adset = params.get('adset') ?? '';
  const pick = (next: Record<string, string>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) { if (v) p.set(k, v); else p.delete(k); }
    setParams(p, { replace: true });
    setAll(false);
  };

  // A campaign link from the Overview decides the network, so the page opens on that campaign.
  const fromLink = d?.ads.find((a) => a.campaignKey === campaign)?.network;
  const net = d?.networks.find((n) => n.network === (focus ?? fromLink)) ?? [...(d?.networks ?? [])].sort((a, b) => b.spend - a.spend)[0];
  const label = net?.network === 'meta' ? 'lead' : 'conversion';
  const mine = useMemo(() => (d && net ? d.ads.filter((a) => a.network === net.network) : []), [d, net]);
  const campaigns = useMemo(() => {
    const seen = new Map<string, { name: string; spend: number }>();
    for (const a of mine) seen.set(a.campaignKey, { name: a.campaign, spend: (seen.get(a.campaignKey)?.spend ?? 0) + a.spend });
    return [...seen.entries()].sort((a, b) => b[1].spend - a[1].spend);
  }, [mine]);
  const inCampaign = mine.filter((a) => !campaign || a.campaignKey === campaign);
  const inScope = inCampaign.filter((a) => !adset || a.adsetKey === adset);
  const q = text.trim().toLowerCase();
  const match = (s: string) => !q || s.toLowerCase().includes(q);
  const found = inScope.filter((a) => match(`${a.name} ${a.adset} ${a.campaign} ${a.title} ${a.body}`));
  const ads = sortRows(found.filter((a) => tab === 'all' || a.running === (tab === 'on')), adSort);
  const setsFound = (d?.adsets ?? []).filter((s) => s.network === net?.network && (!campaign || s.campaignKey === campaign) && match(`${s.name} ${s.campaign}`));
  const setRows = sortRows(setsFound.filter((s) => tab === 'all' || s.running === (tab === 'on')), setSort);
  const shownAll = view === 'ads' ? found : setsFound;
  const total = shownAll.length;
  const on = shownAll.filter((x) => x.running).length;

  // Compared with the average of the ads in view, and only once an ad has enough results to be fair.
  const sum = inScope.reduce((t, a) => ({ spend: t.spend + a.spend, results: t.results + a.results }), { spend: 0, results: 0 });
  const average = sum.results > 0 ? sum.spend / sum.results : null;
  const proven = inScope.filter((a) => a.results >= PROVEN && a.costPerResult !== null).sort((a, b) => a.costPerResult! - b.costPerResult!);
  const badges = new Map<string, Badge>();
  if (average && proven.length > 1) {
    const best = proven[0]!;
    const worst = proven.at(-1)!;
    if (best.costPerResult! <= average * 0.8) badges.set(best.key, { tone: 'good', text: `Cheapest ${label}s` });
    if (worst.costPerResult! >= average * 1.3) badges.set(worst.key, { tone: 'warn', text: `Costliest ${label}s` });
  }

  if (!d) {
    return <div className="page"><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  }
  if (d.mode === 'empty') {
    return <div className="page"><header className="page-head"><div><h1>Ads</h1></div></header><div className="panel empty"><p>Connect an ad account first. Its ad sets and ads appear here.</p><Link className="btn btn-primary" to="/networks">Choose a network <ArrowRight size={16} aria-hidden /></Link></div></div>;
  }

  const stale = loading && (d.range.days !== days || (!!currency && d.currency !== currency) || [...d.selected].sort().join() !== [...accounts].sort().join());
  const group = net?.groupLabel ?? 'Ad sets';
  const one = group.slice(0, -1).toLowerCase();
  const campaignName = campaigns.find(([k]) => k === campaign)?.[1].name;
  const campaignNow = d.campaigns.find((c) => c.key === campaign);
  const adsetName = mine.find((a) => a.adsetKey === adset)?.adset;
  const SHOW = layout === 'grid' ? 12 : 15;
  const exportRows = () => view === 'ads'
    ? downloadCsv(`ads-${d.range.from}-to-${d.range.to}.csv`, [['Ad', 'Network', 'Account', 'Campaign', group.slice(0, -1), 'Status', `Spend (${d.currency})`, 'Views', 'Clicks', 'Click rate %', 'Results', `Cost per result (${d.currency})`],
      ...ads.map((a) => [a.name, networkName(a.network), a.account, a.campaign, a.adset, readable(a.status), a.spend, a.impressions, a.clicks, a.ctr === null ? null : (a.ctr * 100).toFixed(2), a.results, a.costPerResult?.toFixed(2) ?? null])])
    : downloadCsv(`${one.replace(' ', '-')}s-${d.range.from}-to-${d.range.to}.csv`, [[group.slice(0, -1), 'Network', 'Account', 'Campaign', 'Status', 'Ads', `Spend (${d.currency})`, 'Views', 'Clicks', 'Click rate %', 'Results', `Cost per result (${d.currency})`],
      ...setRows.map((s) => [s.name, networkName(s.network), s.account, s.campaign, readable(s.status), s.ads, s.spend, s.impressions, s.clicks, s.ctr === null ? null : (s.ctr * 100).toFixed(2), s.results, s.costPerResult?.toFixed(2) ?? null])]);
  const most = Math.max(...setRows.map((s) => s.spend), 1);

  return (
    <div className="page">
      {d.mode === 'demo' && <div className="demo-bar" role="note"><span><b>Sample data.</b> Every ad, picture and number here is invented.</span></div>}
      <header className="page-head">
        <div><h1>Ads</h1><p className="muted">Which {group.toLowerCase()} and ads bring your {label}s. {shortDate(d.range.from)} to {shortDate(d.range.to)}, full days only.{d.syncing ? ' Updating now…' : ''}</p></div>
        <div className="controls">
          <div className="seg" role="group" aria-label="Period">{[7, 14, 30].map((n) => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} days</button>)}</div>
          {d.choices.length > 1 && <AccountFilter choices={d.choices} value={accounts} onChange={(ids) => { setAccounts(ids); pick({ campaign: '', adset: '' }); }} />}
          {d.currencies.length > 1 && <select className="form-select w-auto" aria-label="Currency" value={currency || d.currency} onChange={(e) => { setCurrency(e.target.value); setAccounts([]); pick({ campaign: '', adset: '' }); }}>{d.currencies.map((c) => <option key={c}>{c}</option>)}</select>}
        </div>
      </header>
      {error && <div className="alert alert-danger" role="alert">{error}</div>}
      {done && <div className="alert alert-success" role="status">{done}</div>}
      {d.problems.map((p) => <div key={p.account} className="alert alert-warning" role="status"><b>Ad details for {p.account} could not be read.</b> {p.message} Campaign numbers on the Overview are still up to date.</div>)}

      <div className={`stack ${stale ? 'stale' : ''}`}>
        <div className="filter-row">
          {d.networks.length > 1 && <div className="seg" role="group" aria-label="Network">{d.networks.map((n) => <button key={n.network} aria-pressed={net?.network === n.network} onClick={() => { setFocus(n.network); pick({ campaign: '', adset: '' }); }}>{networkName(n.network).split(' ')[0]}</button>)}</div>}
          <select className="form-select w-auto camp-pick" aria-label="Campaign" value={campaigns.some(([k]) => k === campaign) ? campaign : ''} onChange={(e) => pick({ campaign: e.target.value, adset: '' })}>
            <option value="">All campaigns ({campaigns.length})</option>
            {campaigns.map(([k, c]) => <option key={k} value={k}>{c.name}</option>)}
          </select>
          {onControl && net && campaignNow && <ControlButton network={net.network} level="campaign" item={campaignNow} onOpen={onControl} />}
          {onControl && net && campaignNow && <EditButton network={net.network} level="campaign" item={campaignNow} onOpen={setEditing} />}
          {adsetName && <span className="chip">{group.slice(0, -1)}: {adsetName}<button onClick={() => pick({ adset: '' })} aria-label={`Show all ${group.toLowerCase()}`}><X size={14} /></button></span>}
          {campaign && !campaignName && <span className="chip">That campaign had no ads in this period<button onClick={() => pick({ campaign: '' })} aria-label="Show all campaigns"><X size={14} /></button></span>}
        </div>

        {!mine.length ? (
          <div className="panel empty"><p className="mb-0">{d.syncing ? 'Reading your ads. This page fills in by itself.' : 'No ads ran in this period.'}</p></div>
        ) : <>
          <div className="ads-top">
            <dl className="kpi-grid three">
              <div className="kpi"><dt>Spend</dt><dd>{money(sum.spend, d.currency)}</dd><span className="change">{campaignName ?? 'All campaigns'}</span></div>
              <div className="kpi"><dt>{label[0]!.toUpperCase() + label.slice(1)}s</dt><dd>{count(sum.results)}</dd><span className="change">{inScope.length} {inScope.length === 1 ? 'ad' : 'ads'} in {new Set(inScope.map((a) => a.adsetKey)).size} {group.toLowerCase()}</span></div>
              <div className="kpi"><dt>Cost per {label}</dt><dd>{money(average, d.currency)}</dd><span className="change">Average of these ads</span></div>
            </dl>
            {net && <CostChart ads={inScope} network={net.network} label={label} currency={d.currency} average={average} />}
          </div>

          <section className="panel" aria-labelledby="list-title">
            <div className="panel-head">
              <h2 id="list-title" className="visually-hidden">{view === 'ads' ? 'Ads' : group}</h2>
              <div className="seg big" role="tablist" aria-label="Show">
                <button role="tab" aria-selected={view === 'ads'} aria-pressed={view === 'ads'} onClick={() => { setView('ads'); setAll(false); }}>Ads {inScope.length}</button>
                <button role="tab" aria-selected={view === 'sets'} aria-pressed={view === 'sets'} onClick={() => { setView('sets'); setAll(false); pick({ adset: '' }); }}>{group} {new Set(inCampaign.map((a) => a.adsetKey)).size}</button>
              </div>
              <div className="seg" role="group" aria-label="Status">{([['all', 'All', total], ['on', 'Running', on], ['off', 'Not running', total - on]] as const).map(([id, l, n]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{l} {n}</button>)}</div>
              <label className="search small-search"><Search size={17} aria-hidden /><span className="visually-hidden">Search</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={view === 'ads' ? 'Search ads' : `Search ${group.toLowerCase()}`} /></label>
            </div>
            <div className="list-tools">
              {view === 'ads' && <>
                <label className="sort-pick"><span className="muted">Sort</span>
                  <select className="form-select w-auto" value={`${adSort.key}:${adSort.down}`} onChange={(e) => { const [key, down] = e.target.value.split(':'); setAdSort({ key: key as SortKey, down: down === 'true' }); }}>
                    {SORTS.map(([k, down, l]) => <option key={k} value={`${k}:${down}`}>{l}</option>)}
                    {!SORTS.some(([k, down]) => k === adSort.key && down === adSort.down) && <option value={`${adSort.key}:${adSort.down}`}>Table order</option>}
                  </select>
                </label>
                <div className="seg" role="group" aria-label="Layout">
                  <button aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Grid2x2 size={16} aria-hidden /> Pictures</button>
                  <button aria-pressed={layout === 'table'} onClick={() => setLayout('table')}><List size={16} aria-hidden /> Table</button>
                </div>
              </>}
              <Button variant="outline-secondary" className="ms-auto" disabled={view === 'ads' ? !ads.length : !setRows.length} onClick={exportRows}><Download size={16} aria-hidden /> Export</Button>
            </div>

            {view === 'ads' ? (!ads.length ? <p className="muted mb-0">No ad matches. Clear the search or choose All.</p> : layout === 'grid' ? (
              <div className="ad-grid">{(all ? ads : ads.slice(0, SHOW)).map((a) => <AdCard key={a.key} ad={a} label={label} currency={d.currency} badge={badges.get(a.key)} onPreview={setPreviewing} onControl={onControl} onEdit={setEditing} />)}</div>
            ) : (
              <div className="scroll" tabIndex={0}>
                <table className="data camp-table">
                  <Head cols={AD_COLS(net?.resultsLabel ?? 'Results')} sort={adSort} onSort={setAdSort} />
                  <tbody>{(all ? ads : ads.slice(0, SHOW)).map((a) => (
                    <tr key={a.key}>
                      <td><span className="cell-name">{a.canPreview ? <button className="thumb thumb-btn" onClick={() => setPreviewing(a)} aria-label={`${a.kind === 'video' ? 'Play' : 'Preview'} ${a.name}`}><Picture ad={a} small />{a.kind === 'video' && <Play size={16} aria-hidden />}</button> : <span className="thumb"><Picture ad={a} small /></span>}<span><strong>{a.name}</strong><small><i className={`dot ${a.running ? 'on' : ''}`} />{readable(a.status)}, {a.adset}</small>{onControl && <span className="ad-tools"><ControlButton network={a.network} level="ad" item={a} onOpen={onControl} /><EditButton network={a.network} level="ad" item={a} onOpen={setEditing} /></span>}</span></span></td>
                      <td className="num">{money(a.spend, d.currency)}</td><td className="num">{count(a.impressions)}</td><td className="num">{count(a.clicks)}</td>
                      <td className="num">{percent(a.ctr)}</td><td className="num">{count(a.results)}</td><td className="num">{money(a.costPerResult, d.currency)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )) : (!setRows.length ? <p className="muted mb-0">No {one} matches. Clear the search or choose All.</p> : (
              <div className="scroll" tabIndex={0}>
                <table className="data camp-table">
                  <Head cols={[['name', group.slice(0, -1)], ['spend', 'Spend'], ['impressions', 'Views'], ['clicks', 'Clicks'], ['ctr', 'Click rate'], ['results', net?.resultsLabel ?? 'Results'], ['costPerResult', 'Cost each'], ['ads', 'Ads']]} sort={setSort} onSort={setSetSort} />
                  <tbody>{(all ? setRows : setRows.slice(0, SHOW)).map((s: AdsetRow) => (
                    <tr key={s.key}>
                      <td><span className="cell-name"><span className="thumbs" aria-hidden>{s.images.length ? s.images.map((src) => <img key={src} src={src} alt="" loading="lazy" />) : <Logo id={s.network} name={networkName(s.network)} size={30} />}</span>
                        <span><button className="name-link" onClick={() => { pick({ adset: s.key, campaign: s.campaignKey }); setView('ads'); }}>{s.name}</button><small><i className={`dot ${s.running ? 'on' : ''}`} />{readable(s.status)}, {s.campaign}</small>{onControl && <span className="ad-tools"><ControlButton network={s.network} level="adset" item={s} onOpen={onControl} /><EditButton network={s.network} level="adset" item={s} onOpen={setEditing} /></span>}</span></span></td>
                      <td className="num"><span className="spend-bar">{money(s.spend, d.currency)}<i style={{ width: `${(s.spend / most) * 100}%`, background: `var(--net-${s.network})` }} /></span></td>
                      <td className="num">{count(s.impressions)}</td><td className="num">{count(s.clicks)}</td><td className="num">{percent(s.ctr)}</td>
                      <td className="num">{count(s.results)}</td><td className="num">{money(s.costPerResult, d.currency)}</td><td className="num">{s.ads}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ))}
            {(view === 'ads' ? ads.length : setRows.length) > SHOW && <button className="text-btn mt-3" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${view === 'ads' ? ads.length : setRows.length}`}</button>}
            {canCreate && net && d.readOnly.includes(net.network) && <p className="note">To {net.network === 'meta' ? 'pause, restart and edit ads here, turn on ad creation for your Meta login' : `pause and restart ads here, turn on pause and restart for ${networkName(net.network)}`} on the <Link to="/networks">Ad networks</Link> page.</p>}
            <p className="note">{view === 'sets' ? `Open ${one === 'ad set' ? 'an ad set' : 'an ad group'} to see its ads. ` : ''}{net?.network === 'meta' ? 'Leads are counted by Meta. Ads with another goal, such as messages, can show 0.' : net?.network === 'openai' ? 'Conversions are counted by ChatGPT Ads, and only once conversion tracking is set up in ChatGPT Ads Manager.' : 'Conversions are counted by Google, as set up in your Google Ads account.'}</p>
          </section>
        </>}
      </div>
      <ControlDialog target={target} onClose={() => setTarget(null)} onDone={(message) => { setTarget(null); setDone(message); void reload(); }} />
      <EditDialog target={editing} onClose={() => setEditing(null)} onDone={(message) => { setEditing(null); setDone(message); void reload(); }} />
      <AdPreview ad={previewing} onClose={() => setPreviewing(null)} />
    </div>
  );
}
