import { networkName, PROVEN_DAYS, summarize, WINNER_DAYS, type CompetitorAdDto, type ScoredAd, type ShareGroup, type CompetitorsDto, type FoundPage, type MediaFilter, type WatchDto, type WatchKind } from '@puppy/shared';
import { AlertTriangle, ArrowRight, ArrowDownRight, ArrowUpRight, ExternalLink, Image as ImageIcon, Layers, Play, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Logo } from '../components/Logo';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { ago, count, shortDate } from '../lib/format';

const day = (iso: string) => shortDate(iso.slice(0, 10));

const KINDS: [WatchKind, string, string][] = [
  ['keyword', 'Keyword', 'Words people use in ads, like "java full stack course". Searches Facebook and Instagram ads. The first search reads 3 pages (3 credits), then 1 a night.'],
  ['meta_page', 'Facebook page', 'A competitor\'s Facebook page. Shows every ad that page runs on Facebook and Instagram. The first search reads up to 10 pages (10 credits), then 1 a night.'],
  ['google_advertiser', 'Google advertiser', 'A competitor\'s Google Ads account. Shows their Search, YouTube and Display ads. The first search reads up to 10 pages (10 credits), then 1 a night.'],
];
const KIND_NAME: Record<WatchKind, string> = { keyword: 'Keyword', meta_page: 'Facebook page', google_advertiser: 'Google advertiser' };
const LANGS: [string, string][] = [['en', 'English'], ['te', 'Telugu'], ['hi', 'Hindi']];
const LANG_NAME: Record<string, string> = { en: 'English', te: 'Telugu', hi: 'Hindi', other: 'Other' };
const FORMAT_NAME: Record<CompetitorAdDto['format'], string> = { video: 'Video', image: 'Picture', carousel: 'Carousel', text: 'Text only' };
const SORTS = { long: 'Longest running', versions: 'Most versions', new: 'Newest first' } as const;
type SortKey = keyof typeof SORTS;

const place = (p: string) => p.split('_').join(' ').replace(/^./, (c) => c.toUpperCase());
const domain = (link: string) => { try { return new URL(link).hostname.replace(/^www\./, ''); } catch { return ''; } };

function AddWatch({ onAdded }: { onAdded: () => void }) {
  const [kind, setKind] = useState<WatchKind>('keyword');
  const [text, setText] = useState('');
  const [found, setFound] = useState<FoundPage[] | null>(null);
  const [picked, setPicked] = useState<FoundPage | null>(null);
  const [media, setMedia] = useState<MediaFilter>('all');
  const [langs, setLangs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reset = (k: WatchKind) => { setKind(k); setFound(null); setPicked(null); setError(''); };
  const find = async () => {
    if (text.trim().length < 2) return setError('Type at least 2 letters.');
    setBusy(true); setError(''); setPicked(null);
    try { setFound((await http.get<FoundPage[]>('/competitors/find', { params: { kind, q: text.trim() } })).data); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (kind !== 'keyword' && !picked) return void find();
    if (kind === 'keyword' && text.trim().length < 2) return setError('Type at least 2 letters.');
    setBusy(true); setError('');
    try {
      await http.post('/competitors/watches', kind === 'keyword'
        ? { kind, value: text.trim(), mediaType: media, languages: langs }
        : { kind, value: picked!.id, label: picked!.name, mediaType: kind === 'meta_page' ? media : 'all', languages: kind === 'meta_page' ? langs : [] });
      setText(''); setFound(null); setPicked(null); onAdded();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };

  const hint = KINDS.find(([k]) => k === kind)![2];
  return (
    <form className="watch-add" onSubmit={add}>
      <div className="seg wrap" role="group" aria-label="What to follow">{KINDS.map(([k, l]) => <button type="button" key={k} aria-pressed={kind === k} onClick={() => reset(k)}>{l}</button>)}</div>
      <p className="muted small mb-2">{hint}</p>
      <div className="watch-line">
        <label className="search"><Search size={17} aria-hidden /><span className="visually-hidden">{kind === 'keyword' ? 'Keyword' : 'Competitor name'}</span>
          <input value={text} maxLength={100} onChange={(e) => { setText(e.target.value); setPicked(null); }} placeholder={kind === 'keyword' ? 'For example: data science course Hyderabad' : 'Competitor name, for example: Naresh IT'} />
        </label>
        {kind !== 'keyword' && <Button type="button" variant="outline-secondary" disabled={busy} onClick={find}>Find</Button>}
      </div>
      {found && kind !== 'keyword' && (
        found.length === 0 ? <p className="muted small mt-2">Nothing found. Try a shorter name.</p> : (
          <ul className="found" aria-label="Pick one">
            {found.map((p) => (
              <li key={p.id}><button type="button" aria-pressed={picked?.id === p.id} onClick={() => setPicked(p)}>
                <span className="found-pic" aria-hidden>{p.name.slice(0, 1)}</span>
                <span><b>{p.name}</b><small className="muted">{p.detail}</small></span>
              </button></li>
            ))}
          </ul>
        )
      )}
      {kind !== 'google_advertiser' && (
        <div className="watch-opts">
          <label>Ads with <select className="form-select form-select-sm w-auto d-inline-block" value={media} onChange={(e) => setMedia(e.target.value as MediaFilter)}><option value="all">any format</option><option value="video">videos only</option><option value="image">pictures only</option></select></label>
          <fieldset><legend className="visually-hidden">Languages</legend>In {LANGS.map(([id, l]) => (
            <label key={id} className="check"><input type="checkbox" checked={langs.includes(id)} onChange={(e) => setLangs(e.target.checked ? [...langs, id] : langs.filter((x) => x !== id))} /> {l}</label>
          ))}<small className="muted">{langs.length ? '' : '(all languages)'}</small></fieldset>
        </div>
      )}
      {error && <p className="text-danger small mt-2 mb-0" role="alert">{error}</p>}
      <Button type="submit" className="mt-3" disabled={busy || (kind !== 'keyword' && !picked)}><Plus size={16} aria-hidden /> {kind === 'keyword' ? 'Follow this keyword' : picked ? `Follow ${picked.name}` : 'Find and pick one first'}</Button>
    </form>
  );
}

function WatchRow({ w, owner, onRemoved }: { w: WatchDto; owner: boolean; onRemoved: () => void }) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    if (!window.confirm(`Stop following "${w.label}"? Ads found only through it are removed from Puppy.`)) return;
    setBusy(true);
    try { await http.delete(`/competitors/watches/${w.id}`); onRemoved(); } catch (e) { window.alert(errorText(e)); setBusy(false); }
  };
  const extra = [w.mediaType !== 'all' && (w.mediaType === 'video' ? 'videos only' : 'pictures only'), w.languages.length > 0 && w.languages.map((l) => LANG_NAME[l]).join(', ')].filter(Boolean).join(' · ');
  return (
    <li className="watch">
      <span className="watch-kind">{w.kind === 'google_advertiser' ? <Logo id="google" name="Google" size={22} /> : <Logo id="meta" name="Meta" size={22} />}</span>
      <span className="watch-main">
        <b>{w.label}</b>
        <small className="muted">{KIND_NAME[w.kind]}{extra && ` · ${extra}`}</small>
        {w.lastError ? <small className="text-danger"><AlertTriangle size={13} aria-hidden /> {w.lastError}</small>
          : <small className="muted">{w.lastRunAt ? `${count(w.adsFound)} ads found · searched ${ago(w.lastRunAt)}` : 'Searching now…'}</small>}
      </span>
      {owner && <button className="watch-remove" disabled={busy} onClick={remove} aria-label={`Stop following ${w.label}`}><Trash2 size={17} aria-hidden /></button>}
    </li>
  );
}

function Media({ ad }: { ad: CompetitorAdDto }) {
  const [broken, setBroken] = useState(false);
  if (ad.video) return <video controls preload="none" poster={ad.image ?? undefined} src={ad.video} aria-label={`Video ad from ${ad.advertiser}`} />;
  if (ad.image && !broken) return <img src={ad.image} alt="" loading="lazy" onError={() => setBroken(true)} />;
  return <div className="text-ad">{ad.title && <b>{ad.title}</b>}<p>{ad.body ? ad.body.slice(0, 220) : 'No picture was kept for this ad.'}</p></div>;
}

function CompCard({ ad, scored }: { ad: CompetitorAdDto; scored?: ScoredAd }) {
  const [open, setOpen] = useState(false);
  const long = ad.body.length > 160;
  const site = domain(ad.link);
  return (
    <article className="ad-card comp-card">
      <div className={`ad-pic ${ad.video ? 'is-video' : ''}`}>
        <Media ad={ad} />
        {!ad.video && ad.format === 'video' && ad.sourceLink && <a className="play-btn" href={ad.sourceLink} target="_blank" rel="noreferrer" aria-label={`Watch this video from ${ad.advertiser} on the Ad Library`} title="Too large to keep. Opens the Ad Library."><Play size={30} aria-hidden /></a>}
        {!ad.video && ad.format !== 'image' && ad.format !== 'text' && <span className="ad-tag">{ad.format === 'video' ? <><Play size={13} aria-hidden /> Video</> : <><Layers size={13} aria-hidden /> Carousel</>}</span>}
        {scored ? <span className="ad-badge good" title={scored.reasons.join(' · ')}>Winner score {scored.score}</span>
          : ad.daysRunning !== null && ad.daysRunning >= WINNER_DAYS && <span className="ad-badge good">Running {ad.daysRunning} days</span>}
      </div>
      <div className="ad-body">
        <strong className="ad-name" title={ad.advertiser}>{ad.advertiser}</strong>
        <small className="muted ad-where"><i className={`dot ${ad.active ? 'on' : ''}`} />{ad.active ? 'Running now' : 'Stopped'} · {networkName(ad.source).split(' ')[0]}{ad.platforms.length > 0 && ` · ${ad.platforms.map(place).join(', ')}`}</small>
        <dl className="ad-nums">
          <div><dt>Days running</dt><dd>{ad.daysRunning ?? '–'}</dd></div>
          <div><dt>Versions</dt><dd>{ad.versions}</dd></div>
          <div><dt>Started</dt><dd>{ad.startDate ? day(ad.startDate) : '–'}</dd></div>
          <div><dt>{ad.active ? 'Last seen' : 'Ended'}</dt><dd>{day(ad.active ? ad.lastSeenAt : ad.endDate ?? ad.lastSeenAt)}</dd></div>
        </dl>
        {ad.title && (ad.video || ad.image) && <b className="comp-title">{ad.title}</b>}
        {ad.body && (ad.video || ad.image) && <p className={`comp-text ${open ? 'open' : ''}`}>{ad.body}</p>}
        {long && (ad.video || ad.image) && <button className="text-btn small" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Read all'}</button>}
        <div className="comp-tags">
          <span>{FORMAT_NAME[ad.format]}</span>
          {ad.language !== 'other' && <span>{LANG_NAME[ad.language]}</span>}
          {ad.cities.map((c) => <span key={c}>{c}</span>)}
          {ad.cta && <span className="cta">{ad.cta}</span>}
        </div>
        <div className="comp-links">
          {site && <small className="muted" title={ad.link}>Goes to {site}</small>}
          {ad.sourceLink && <a href={ad.sourceLink} target="_blank" rel="noreferrer" className="small">See it on {ad.source === 'meta' ? 'Ad Library' : 'Google'} <ExternalLink size={13} aria-hidden /></a>}
        </div>
      </div>
    </article>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

function Compare({ group, winners, rest }: { group: ShareGroup; winners: number; rest: number }) {
  if (!group.rows.length) return null;
  return (
    <section className="panel sum-group" aria-labelledby={`sum-${group.id}`}>
      <h3 id={`sum-${group.id}`}>{group.title}</h3>
      <ul className="sum-rows">
        {group.rows.map((r) => (
          <li key={r.key} title={`${r.label}: ${r.winnerCount} of ${winners} winners (${pct(r.winners)}), ${r.restCount} of ${rest} of the rest (${pct(r.rest)})`}>
            <span className="sum-label">{r.label}</span>
            <span className="sum-bar"><i className="win" style={{ width: pct(r.winners) }} /></span><span className="sum-val">{pct(r.winners)}</span>
            <span className="sum-bar"><i className="rest" style={{ width: pct(r.rest) }} /></span><span className="sum-val muted">{pct(r.rest)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Summary({ ads, watches, onAdvertiser }: { ads: CompetitorAdDto[]; watches: WatchDto[]; onAdvertiser: (name: string) => void }) {
  const counts = { meta: ads.filter((a) => a.source === 'meta').length, google: ads.filter((a) => a.source === 'google').length };
  const [net, setNet] = useState<'meta' | 'google'>(counts.meta >= counts.google ? 'meta' : 'google');
  const [watch, setWatch] = useState('');
  const scope = useMemo(() => ads.filter((a) => a.source === net && (!watch || a.watches.includes(watch))), [ads, net, watch]);
  const s = useMemo(() => summarize(scope), [scope]);
  return (
    <div className="summary">
      <div className="comp-filters">
        {counts.meta > 0 && counts.google > 0 && <div className="seg" role="group" aria-label="Network">{(['meta', 'google'] as const).map((n) => <button key={n} aria-pressed={net === n} onClick={() => setNet(n)}>{n === 'meta' ? 'Facebook and Instagram' : 'Google'}</button>)}</div>}
        {watches.length > 1 && <select className="form-select w-auto" aria-label="Found through" value={watch} onChange={(e) => setWatch(e.target.value)}><option value="">Everything followed</option>{watches.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select>}
      </div>
      <p className="muted small mb-3">A <b>winner</b> is an ad that ran {WINNER_DAYS} days or more. Advertisers stop ads that bring no leads, so a long run is the best sign anyone can see. <b>The rest</b> ran less than {WINNER_DAYS} days.{counts.meta > 0 && counts.google > 0 ? ' Facebook and Google ads are summed up separately.' : ''}</p>
      <dl className="kpi-grid mb-4">
        <div className="kpi"><dt>Ads looked at</dt><dd>{count(s.total)}</dd></div>
        <div className="kpi"><dt>Winners, {WINNER_DAYS}+ days</dt><dd>{count(s.winners)}</dd></div>
        <div className="kpi"><dt>Proven, {PROVEN_DAYS}+ days</dt><dd>{count(s.proven)}</dd></div>
        <div className="kpi"><dt>Competitors with a winner</dt><dd>{count(s.advertisers.length)}</dd></div>
      </dl>

      <section className="panel mb-4" aria-labelledby="sum-findings">
        <h2 id="sum-findings" className="mb-3">What the winners do differently</h2>
        {s.enough ? (s.findings.length ? (
          <ul className="findings">{s.findings.map((f) => <li key={f.label} className={f.more ? 'up' : 'down'}>{f.more ? <ArrowUpRight size={18} aria-hidden /> : <ArrowDownRight size={18} aria-hidden />}<span>{f.text}</span></li>)}</ul>
        ) : <p className="muted mb-0">Winners and the rest look alike so far. No difference is bigger than 15 points.</p>)
          : <p className="muted mb-0">Puppy needs at least 5 winners and 5 other ads to compare. It has {s.winners} winners and {s.rest} others here. Follow more competitors or keywords.</p>}
        {s.words.winners !== null && s.words.rest !== null && <p className="note">Text length: winners use about <b>{s.words.winners} words</b>, the rest about <b>{s.words.rest} words</b>.</p>}
      </section>

      {s.total > 0 && <>
        <div className="sum-head">
          <h2>Winners against the rest</h2>
          <ul className="legend" aria-label="Legend"><li><i className="win" />Winners ({s.winners})</li><li><i className="rest" />The rest ({s.rest})</li></ul>
        </div>
        <p className="muted small">Share of ads in each group. Hover a row for the counts.</p>
        <div className="sum-grid mb-4">{s.groups.map((g) => <Compare key={g.id} group={g} winners={s.winners} rest={s.rest} />)}</div>
      </>}

      {s.top.length > 0 && <>
        <h2 className="mb-1">Top winning ads</h2>
        <p className="muted small">Ranked by a winner score out of 100: how long it ran (55), how many versions run (20), still running (15), shown on 2+ apps (10).</p>
        <div className="ad-grid mb-4">{s.top.map((t) => <CompCard key={t.ad.id} ad={t.ad} scored={t} />)}</div>
      </>}

      {s.advertisers.length > 0 && (
        <section className="panel" aria-labelledby="sum-adv">
          <h2 id="sum-adv" className="mb-3">Competitors with the most winners</h2>
          <div className="scroll"><table className="data">
            <thead><tr><th>Competitor</th><th className="num">Winners</th><th className="num">{PROVEN_DAYS}+ days</th><th className="num">All ads</th></tr></thead>
            <tbody>{s.advertisers.map((r) => <tr key={r.name}><td><button className="name-link" onClick={() => onAdvertiser(r.name)}>{r.name}</button></td><td className="num">{r.winners}</td><td className="num">{r.proven}</td><td className="num">{r.total}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
    </div>
  );
}

export function CompetitorsPage({ owner, admin }: { owner: boolean; admin: boolean }) {
  const { data: d, error, loading, reload } = useApi<CompetitorsDto>('/competitors');
  usePolling(!!d?.running || !!d?.saving, reload, 5000);
  const [runError, setRunError] = useState('');
  const [started, setStarted] = useState(false);
  const [source, setSource] = useState<'' | 'meta' | 'google'>('');
  const [advertiser, setAdvertiser] = useState('');
  const [watch, setWatch] = useState('');
  const [lang, setLang] = useState('');
  const [format, setFormat] = useState('');
  const [city, setCity] = useState('');
  const [minDays, setMinDays] = useState(0);
  const [activeOnly, setActiveOnly] = useState(false);
  const [text, setText] = useState('');
  const [sort, setSort] = useState<SortKey>('long');
  const [shown, setShown] = useState(60);
  const [view, setView] = useState<'summary' | 'ads'>('summary');

  const ads = d?.ads ?? [];
  const choices = useMemo(() => ({
    advertisers: [...new Set(ads.map((a) => a.advertiser))].sort((a, b) => a.localeCompare(b)),
    cities: [...new Set(ads.flatMap((a) => a.cities))].sort(),
    sources: new Set(ads.map((a) => a.source)),
  }), [ads]);
  const list = useMemo(() => {
    const q = text.trim().toLowerCase();
    const out = ads.filter((a) => (!source || a.source === source) && (!advertiser || a.advertiser === advertiser) && (!watch || a.watches.includes(watch))
      && (!lang || a.language === lang) && (!format || a.format === format) && (!city || a.cities.includes(city))
      && (!minDays || (a.daysRunning ?? 0) >= minDays) && (!activeOnly || a.active)
      && (!q || `${a.advertiser} ${a.title} ${a.body} ${a.cta}`.toLowerCase().includes(q)));
    const by: Record<SortKey, (a: CompetitorAdDto, b: CompetitorAdDto) => number> = {
      long: (a, b) => (b.daysRunning ?? -1) - (a.daysRunning ?? -1),
      versions: (a, b) => b.versions - a.versions || (b.daysRunning ?? -1) - (a.daysRunning ?? -1),
      new: (a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''),
    };
    return out.sort(by[sort]);
  }, [ads, source, advertiser, watch, lang, format, city, minDays, activeOnly, text, sort]);

  const run = async () => {
    setRunError('');
    try { await http.post('/competitors/run'); setStarted(true); void reload(); } catch (e) { setRunError(errorText(e)); }
  };
  const clear = () => { setSource(''); setAdvertiser(''); setWatch(''); setLang(''); setFormat(''); setCity(''); setMinDays(0); setActiveOnly(false); setText(''); };
  const filtered = !!(source || advertiser || watch || lang || format || city || minDays || activeOnly || text);

  if (!d) {
    return <div className="page"><div className="panel empty">{error ? <><p>{error}</p><Button onClick={reload}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  }

  const long = ads.filter((a) => (a.daysRunning ?? 0) >= 30).length;
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Competitor ads</h1><p className="muted">Ads your competitors run on Facebook, Instagram and Google in India. An ad that keeps running for 30 days or more is usually bringing them leads.{d.running ? ' Searching now…' : d.saving ? ` Saving pictures and videos, ${count(d.saving)} left…` : ''}</p></div>
        {owner && d.ready && d.watches.length > 0 && (
          <div className="controls">
            <Button variant="outline-secondary" disabled={!d.canRun || d.running || started || loading} onClick={run} title={d.canRun ? undefined : 'Puppy searched less than 15 minutes ago'}><RefreshCw size={16} aria-hidden /> {d.running || started ? 'Searching…' : 'Search now'}</Button>
          </div>
        )}
      </header>
      {runError && <div className="alert alert-warning" role="alert">{runError}</div>}

      {!d.ready && (
        <div className="panel empty mb-4">
          <p className="mb-0"><b>Competitor search is not set up yet.</b></p>
          {admin ? <><p className="muted mb-1">It needs a key from SearchAPI.io. Add it on the Setup page.</p><Link className="btn btn-primary" to="/setup">Open Setup <ArrowRight size={16} aria-hidden /></Link></>
            : <p className="muted mb-0">Ask the person who runs Puppy to add the SearchAPI.io key on the Setup page.</p>}
        </div>
      )}

      {d.ready && (
        <section className="panel mb-4" aria-labelledby="following">
          <div className="panel-head"><h2 id="following">What Puppy follows</h2><small className="muted">Searched every night at 2:15 am. Puppy keeps a copy of each ad, even after it stops.</small></div>
          <div className="watch-cols">
            {owner && <AddWatch onAdded={reload} />}
            <div>
              {d.watches.length === 0 ? <p className="muted mb-0">{owner ? 'Nothing yet. Add a competitor or a keyword, and Puppy starts searching right away.' : 'Nothing yet. The workspace owner can add competitors and keywords.'}</p>
                : <ul className="watches">{d.watches.map((w) => <WatchRow key={w.id} w={w} owner={owner} onRemoved={reload} />)}</ul>}
            </div>
          </div>
        </section>
      )}

      {ads.length > 0 ? <>
        <div className="seg big mb-3" role="tablist" aria-label="Show">
          <button role="tab" aria-selected={view === 'summary'} aria-pressed={view === 'summary'} onClick={() => setView('summary')}>Summary</button>
          <button role="tab" aria-selected={view === 'ads'} aria-pressed={view === 'ads'} onClick={() => setView('ads')}>All ads {count(ads.length)}</button>
        </div>
        {view === 'summary' ? <Summary ads={ads} watches={d.watches} onAdvertiser={(name) => { clear(); setAdvertiser(name); setView('ads'); window.scrollTo(0, 0); }} /> : <>
        <dl className="kpi-grid three mb-4">
          <div className="kpi"><dt>Ads found</dt><dd>{count(ads.length)}</dd></div>
          <div className="kpi"><dt>Running 30+ days</dt><dd>{count(long)}</dd></div>
          <div className="kpi"><dt>Competitors</dt><dd>{count(choices.advertisers.length)}</dd></div>
        </dl>
        <div className="comp-filters">
          {choices.sources.size > 1 && <div className="seg" role="group" aria-label="Network">{([['', 'All'], ['meta', 'Meta'], ['google', 'Google']] as const).map(([v, l]) => <button key={v} aria-pressed={source === v} onClick={() => setSource(v)}>{l}</button>)}</div>}
          <select className="form-select w-auto" aria-label="Competitor" value={advertiser} onChange={(e) => setAdvertiser(e.target.value)}><option value="">All competitors ({choices.advertisers.length})</option>{choices.advertisers.map((a) => <option key={a}>{a}</option>)}</select>
          {d.watches.length > 1 && <select className="form-select w-auto" aria-label="Found through" value={watch} onChange={(e) => setWatch(e.target.value)}><option value="">Everything followed</option>{d.watches.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select>}
          <select className="form-select w-auto" aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value)}><option value="">Any language</option>{Object.entries(LANG_NAME).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <select className="form-select w-auto" aria-label="Format" value={format} onChange={(e) => setFormat(e.target.value)}><option value="">Any format</option>{Object.entries(FORMAT_NAME).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          {choices.cities.length > 0 && <select className="form-select w-auto" aria-label="City" value={city} onChange={(e) => setCity(e.target.value)}><option value="">Any city</option>{choices.cities.map((c) => <option key={c}>{c}</option>)}</select>}
          <div className="seg" role="group" aria-label="Running for">{[0, 30, 60, 90].map((n) => <button key={n} aria-pressed={minDays === n} onClick={() => setMinDays(n)}>{n ? `${n}+ days` : 'Any time'}</button>)}</div>
          <label className="check"><input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Running now</label>
          <label className="search small-search"><Search size={17} aria-hidden /><span className="visually-hidden">Search ad text</span><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search ad text" /></label>
          <select className="form-select w-auto" aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{Object.entries(SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          {filtered && <button className="text-btn" onClick={clear}><X size={14} aria-hidden /> Clear filters</button>}
        </div>
        <p className="muted small" aria-live="polite">{list.length === ads.length ? `${count(list.length)} ads` : `${count(list.length)} of ${count(ads.length)} ads`}</p>
        {list.length === 0 ? <div className="panel empty"><p className="mb-0">No ads match these filters.</p></div> : <>
          <div className="ad-grid">{list.slice(0, shown).map((a) => <CompCard key={a.id} ad={a} />)}</div>
          {list.length > shown && <div className="text-center mt-4"><Button variant="outline-secondary" onClick={() => setShown(shown + 60)}>Show more ({count(list.length - shown)} left)</Button></div>}
        </>}
        </>}
      </> : d.ready && d.watches.length > 0 && (
        <div className="panel empty"><ImageIcon size={28} className="muted" aria-hidden /><p className="mb-0">{d.running ? 'Searching. Ads appear here by themselves.' : 'No ads found yet. Try a shorter keyword or another competitor.'}</p></div>
      )}
    </div>
  );
}
