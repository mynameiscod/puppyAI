import {
  CTA_LABEL, DRAFT_LIMITS, LIVE_NETWORKS, MEDIA_LIMITS, networkName, PUBLISH_CTAS, PUBLISH_NETWORKS,
  type AdDraftDto, type ConnectionDto, type DraftTargetDto, type LiveNetwork, type PublishCityDto, type PublishFormDto, type PublishLanguageDto, type PublishPageDto,
} from '@puppy/shared';
import { ArrowUpRight, CircleCheck, Eye, Rocket, Save, Search, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AxiosError } from 'axios';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { canEdit, isBusy, isOpen, managerLink, publishAccounts, shortName, statusOf, type PublishAccount } from '../lib/drafts';
import { money, shortDate } from '../lib/format';

/** What each platform has of its own. */
type Part = Pick<DraftTargetDto, 'accountId' | 'pageId' | 'pageName' | 'leadFormId'> & { budget: string };
type Form = Pick<AdDraftDto, 'name' | 'objective' | 'link' | 'startDate' | 'endDate' | 'targeting'>
  & { targets: Partial<Record<LiveNetwork, Part>>; creative: Omit<AdDraftDto['creative'], 'hasMedia' | 'format'> };
type Frame = { url: string; width: number; height: number };

const NO_PART: Part = { accountId: null, pageId: '', pageName: '', leadFormId: '', budget: '' };
const BLANK: Form = {
  name: '', targets: { meta: NO_PART }, objective: 'leads', link: '', startDate: '', endDate: null,
  targeting: { cities: [], ageMin: 18, ageMax: 65, genders: 'all', languages: [], advantageAudience: false },
  creative: { primaryText: '', headline: '', description: '', cta: 'LEARN_MORE' },
};
const RADII = [17, 25, 40, 60, 80];
const PREVIEW_EVERY = 4000;
const AGES = Array.from({ length: 48 }, (_, i) => i + 18);

function toForm(d: AdDraftDto): Form {
  const { hasMedia: _, format: __, ...creative } = d.creative;
  const { name, objective, link, startDate, endDate, targeting } = d;
  const targets = Object.fromEntries(d.targets.map(({ network, accountId, pageId, pageName, leadFormId, dailyBudget }) => [network, { accountId, pageId, pageName, leadFormId, budget: dailyBudget ? String(dailyBudget) : '' }]));
  return { name, objective, link, startDate, endDate, targeting, creative, targets };
}
const whole = (budget: string) => Math.floor(Number(budget) || 0);
/**
 * Empty choices are left out: the server takes a real account and a real date, or nothing. A platform taken off the ad
 * is sent as null, and one that already has the ad is not sent at all.
 */
const toBody = ({ targets, startDate, ...rest }: Form, draft: AdDraftDto | null) => ({
  ...rest, ...(startDate && { startDate }),
  targets: Object.fromEntries(LIVE_NETWORKS.flatMap((n): [LiveNetwork, object | null][] => {
    const part = targets[n], had = draft?.targets.find((t) => t.network === n);
    if (had && !isOpen(had)) return [];
    // A new draft starts with Meta on the server.
    if (!part) return had || (!draft && n === 'meta') ? [[n, null]] : [];
    const { accountId, budget, ...own } = part;
    return [[n, { ...own, dailyBudget: whole(budget), ...(accountId && { accountId }) }]];
  })),
});
const same = (a: Form, b: Form) => JSON.stringify(toBody(a, null)) === JSON.stringify(toBody(b, null));
const todayIn = (timeZone?: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());

function Letters({ text, max }: { text: string; max: number }) {
  return <small className={text.length >= max ? 'text-danger' : 'muted'}>{text.length} / {max} letters</small>;
}

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return <section className="panel" aria-labelledby={`step-${n}`}><h2 id={`step-${n}`} className="ad-step"><span aria-hidden>{n}</span>{title}</h2>{children}</section>;
}

/** Looks things up at Meta while the owner types. A slow old answer never replaces a newer one. */
function Finder<T>({ label, placeholder, url, read, show, onPick }: { label: string; placeholder: string; url: string; read: (data: any) => T[]; show: (item: T) => string; onPick: (item: T) => void }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<T[] | null>(null);
  const [error, setError] = useState('');
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    setFound(null); setError('');
    const q = text.trim();
    if (q.length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      http.get(url, { params: { q } }).then((r) => { if (live) setFound(reader.current(r.data)); }, (e) => { if (live) setError(errorText(e)); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [text, url]);
  return (
    <div className="finder-box">
      <label className="search"><Search size={17} aria-hidden /><span className="visually-hidden">{label}</span>
        <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></label>
      {error && <p className="text-danger small mb-0" role="alert">{error}</p>}
      {found && (found.length
        ? <ul className="finder-list" aria-label="Results">{found.map((item, i) => <li key={i}><button type="button" onClick={() => { onPick(item); setText(''); }}>{show(item)}</button></li>)}</ul>
        : <p className="muted small mb-0" role="status">Nothing found for “{text.trim()}”.</p>)}
    </div>
  );
}

/** Pages and lead forms are read from Meta each time, so a new one appears without reconnecting. */
function useList<T>(url: string | null, key: string) {
  const [state, setState] = useState<{ url: string | null; items: T[] | null; error: string }>({ url: null, items: null, error: '' });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    setState({ url, items: null, error: '' });
    if (!url) return;
    let live = true;
    http.get(url).then((r) => { if (live) setState({ url, items: r.data[key], error: '' }); }, (e) => { if (live) setState({ url, items: null, error: errorText(e) }); });
    return () => { live = false; };
  }, [url, key, again]);
  return { ...state, retry: () => setAgain((n) => n + 1) };
}

/** All platforms together. Days are counted with both ends included. */
function totalLine(form: Form, budget: number, currency: string | null): string {
  if (!budget) return 'Enter a daily budget to see the total.';
  if (!currency) return 'The ad accounts use different currencies, so there is no total for all of them.';
  if (!form.endDate) return `About ${money(budget * 30, currency)} in 30 days. With no end date, it runs until you stop it.`;
  if (!form.startDate || form.endDate < form.startDate) return 'Choose a start date, and an end date after it, to see the total.';
  const days = Math.round((Date.parse(form.endDate) - Date.parse(form.startDate)) / 864e5) + 1;
  return `About ${money(budget * days, currency)} in total, over ${days} ${days === 1 ? 'day' : 'days'}.`;
}

function StatusNote({ t, account }: { t: DraftTargetDto; account?: PublishAccount }) {
  const name = shortName(t.network);
  const link = t.adId && account ? managerLink(t.network, account, t.adId) : null;
  const open = link && <a href={link.url} target="_blank" rel="noreferrer">Open in {link.name} <ArrowUpRight size={14} aria-hidden /></a>;
  if (t.removed) return <div className="alert alert-warning" role="status"><b>This ad was deleted or archived on {name}.</b> It can no longer spend there.</div>;
  switch (t.status) {
    case 'approved': case 'publishing': return <div className="alert alert-info" role="status"><span className="spinner-border spinner-border-sm me-2" aria-hidden />Puppy is creating this ad on {name}, paused. A picture takes under a minute, a video a few minutes. You can leave this page.</div>;
    case 'failed': return <div className="alert alert-danger" role="alert"><b>{name}: the ad was not created.</b> {t.error} Change what is needed below, then try again. Puppy continues from where it stopped.</div>;
    case 'rejected': return <div className="alert alert-danger" role="alert"><b>{name} rejected this ad.</b> {t.reviewNote ?? 'No reason was given.'} {open}</div>;
    case 'in_review': return <div className="alert alert-info" role="status"><b>{name} is reviewing this ad.</b> Puppy checks every hour. {open}</div>;
    case 'active': return <div className="alert alert-success" role="status"><b>This ad is running on {name}.</b> {open}</div>;
    case 'published': return <div className="alert alert-success" role="status"><CircleCheck size={17} aria-hidden /> <b>{name}: created, and paused.</b> It spends nothing yet. To start it, turn on the campaign, the ad set and the ad in {link?.name ?? name}. {open}</div>;
    default: return null;
  }
}

export function CreateAdPage({ canCreate }: { canCreate: boolean }) {
  const { draftId } = useParams();
  const navigate = useNavigate();
  const connections = useApi<ConnectionDto[]>('/connections');
  const accounts = useMemo(() => Object.fromEntries(LIVE_NETWORKS.map((n) => [n, publishAccounts(connections.data ?? [], n)])) as Record<LiveNetwork, PublishAccount[]>, [connections.data]);
  const [draft, setDraft] = useState<AdDraftDto | null>(null);
  const [form, setForm] = useState<Form>(BLANK);
  const [loadError, setLoadError] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState<'' | 'save' | 'upload' | 'preview' | 'approve'>('');
  const [sent, setSent] = useState(0);
  const [saved, setSaved] = useState(false);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [shown, setShown] = useState<LiveNetwork>('meta');
  const [asking, setAsking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const stayAt = useRef<number | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const show = (d: AdDraftDto) => { setDraft(d); setForm(toForm(d)); };
  useEffect(() => {
    // After the first save the address gets the new id. That draft is already here.
    if (draft?.id === draftId) return;
    let live = true;
    setDraft(null); setForm(BLANK); setFrame(null); setErrors([]); setLoadError(''); setSaved(false);
    if (draftId) http.get<AdDraftDto>(`/drafts/${draftId}`).then((r) => { if (live) show(r.data); }, (e) => { if (live) setLoadError(errorText(e)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId]);
  useEffect(() => {
    if (stayAt.current === null) return;
    const y = stayAt.current;
    stayAt.current = null;
    // After the Shell has scrolled up for the new address.
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [draftId]);
  usePolling(!!draft && isBusy(draft), () => { http.get<AdDraftDto>(`/drafts/${draft!.id}`).then((r) => { if (alive.current) show(r.data); }, () => undefined); }, 3000);

  const editable = !draft || canEdit(draft);
  const chosen = LIVE_NETWORKS.filter((n) => form.targets[n]);
  const targetOf = (n: LiveNetwork) => draft?.targets.find((t) => t.network === n);
  /** The platform already has the ad, so its own choices stay as they are. */
  const locked = (n: LiveNetwork) => { const t = targetOf(n); return !!t && !isOpen(t); };
  const pending = chosen.filter((n) => !locked(n));
  const accountOf = (n: LiveNetwork) => accounts[n].find((a) => a.id === form.targets[n]?.accountId);

  // With one ad account there is nothing to choose.
  useEffect(() => {
    if (!editable) return;
    const alone = pending.filter((n) => accounts[n].length === 1 && !form.targets[n]!.accountId);
    if (alone.length) setForm((f) => ({ ...f, targets: { ...f.targets, ...Object.fromEntries(alone.map((n) => [n, { ...f.targets[n]!, accountId: accounts[n][0]!.id }])) } }));
  });

  const m = form.targets.meta;
  const account = accountOf('meta');
  const metaOpen = editable && !!m && !locked('meta');
  const dirty = editable && !same(form, draft ? toForm(draft) : BLANK);
  const pages = useList<PublishPageDto>(account && metaOpen ? `/publish/pages?account=${account.id}` : null, 'pages');
  const forms = useList<PublishFormDto>(account && metaOpen && m.pageId && form.objective === 'leads' ? `/publish/forms?account=${account.id}&page=${m.pageId}` : null, 'forms');
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Any change makes the preview and the messages out of date.
  const change = (next: Partial<Form>) => { setForm((f) => ({ ...f, ...next })); setFrame(null); setErrors([]); setSaved(false); };
  const part = (n: LiveNetwork, next: Partial<Part>) => change({ targets: { ...form.targets, [n]: { ...(form.targets[n] ?? NO_PART), ...next } } });
  const toggle = (n: LiveNetwork) => { const { [n]: had, ...rest } = form.targets; change({ targets: had ? rest : { ...rest, [n]: NO_PART } }); };
  const aim = (next: Partial<Form['targeting']>) => change({ targeting: { ...form.targeting, ...next } });
  const write = (next: Partial<Form['creative']>) => change({ creative: { ...form.creative, ...next } });

  const save = async (): Promise<AdDraftDto> => {
    if (draft && !dirty) return draft;
    const body = toBody({ ...form, name: form.name.trim() || 'New ad' }, draft);
    const id = draft?.id ?? (await http.post<AdDraftDto>('/drafts', {})).data.id;
    let d: AdDraftDto;
    try { d = (await http.put<AdDraftDto>(`/drafts/${id}`, body)).data; } catch (e) {
      // A brand new draft that could not be filled in is not left behind empty.
      if (!draft) await http.delete(`/drafts/${id}`).catch(() => undefined);
      throw e;
    }
    if (!alive.current) return d;
    show(d);
    if (!draft) {
      // A new address scrolls the page to the top. The owner is in the middle of the form, so stay there.
      stayAt.current = window.scrollY;
      navigate(`/create/new/${id}`, { replace: true });
    }
    return d;
  };
  const run = async (what: typeof busy, job: () => Promise<void>) => {
    setBusy(what); setErrors([]); setSaved(false);
    try { await job(); } catch (e) {
      const list = e instanceof AxiosError ? (e.response?.data as { problems?: string[] } | undefined)?.problems : undefined;
      if (alive.current) setErrors(list?.length ? list : [errorText(e)]);
    } finally { if (alive.current) setBusy(''); }
  };

  const upload = (picked: File) => run('upload', async () => {
    const limit = picked.type.startsWith('video/') ? MEDIA_LIMITS.video : MEDIA_LIMITS.image;
    if (picked.size > limit * 1024 * 1024) return setErrors([`Pictures can be up to ${MEDIA_LIMITS.image} MB and videos up to ${MEDIA_LIMITS.video} MB.`]);
    const d = await save();
    setSent(0); setFrame(null);
    const res = await http.post<AdDraftDto>(`/drafts/${d.id}/media`, picked, {
      headers: { 'Content-Type': 'application/octet-stream' }, onUploadProgress: (p) => { if (alive.current) setSent(Math.round((p.progress ?? 0) * 100)); },
    });
    if (alive.current) show(res.data);
  });
  const view = chosen.includes(shown) ? shown : chosen[0] ?? 'meta';
  const preview = () => run('preview', async () => {
    const d = draft && !editable ? draft : await save();
    setFrame(null);
    // Meta needs a moment for a new picture, and minutes for a new video.
    for (let i = 0; i < 90 && alive.current; i++) {
      const res = await http.get<Frame | { preparing: true }>(`/drafts/${d.id}/preview`, { params: { network: view } });
      if (!('preparing' in res.data)) { if (alive.current) setFrame(res.data); return; }
      await new Promise((r) => { setTimeout(r, PREVIEW_EVERY); });
    }
    if (alive.current) setErrors(['The platform is still preparing the video. Try the preview again in a few minutes.']);
  });
  const askApprove = () => run('save', async () => { await save(); if (alive.current) setAsking(true); });
  const approve = () => run('approve', async () => {
    try {
      const res = await http.post<AdDraftDto>(`/drafts/${draft!.id}/approve`);
      if (alive.current) { show(res.data); window.scrollTo(0, 0); }
    } finally { if (alive.current) setAsking(false); }
  });

  const title = <header className="page-head"><div><h1>New ad</h1><p className="muted">Fill it in once. Puppy creates it on every platform you choose, paused. It spends nothing until you turn it on there.</p></div><Link className="btn btn-outline-secondary" to="/create">Back to Create ads</Link></header>;
  if (!canCreate) return <div className="page">{title}<div className="panel empty"><p>Ad creation is not open for your workspace yet.</p><Link className="btn btn-primary" to="/ads">Back to Ads</Link></div></div>;
  const failed = loadError || (!connections.data && connections.error);
  if (failed) return <div className="page">{title}<div className="panel empty"><p role="alert">{failed}</p><Link className="btn btn-primary" to="/create">Back to Create ads</Link></div></div>;
  if (!connections.data || (draftId && !draft)) return <div className="page">{title}<div className="panel empty"><div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div></div></div>;
  if (!PUBLISH_NETWORKS.some((n) => accounts[n].length) && editable) {
    return <div className="page">{title}<div className="panel empty">
      <p>No Meta ad account can create ads yet. Turn on ad creation for your Meta login first.</p>
      <Link className="btn btn-primary" to="/networks">Go to Ad networks</Link>
    </div></div>;
  }

  const t = form.targeting, c = form.creative;
  const ctas = PUBLISH_CTAS[form.objective];
  const video = draft?.creative.format === 'video';
  const today = todayIn(account?.timezone);
  const daily = pending.reduce((sum, n) => sum + whole(form.targets[n]!.budget), 0);
  const currencies = new Set(pending.map((n) => accountOf(n)?.currency ?? 'INR'));
  const total = totalLine(form, daily, currencies.size === 1 ? [...currencies][0]! : null);
  const have = chosen.filter(locked);
  const names = (list: LiveNetwork[]) => new Intl.ListFormat('en').format(list.map(shortName));
  const again = draft?.targets.some((x) => x.status === 'failed');
  return (
    <div className="page create-ad">
      {title}
      {draft?.targets.map((x) => <StatusNote key={x.network} t={x} account={accountOf(x.network)} />)}
      {editable && have.length > 0 && <p className="note">{names(have)} already {have.length === 1 ? 'has' : 'have'} this ad. Changes you make here go only to {pending.length ? names(pending) : 'the other platforms'}.</p>}
      <fieldset disabled={!editable || !!busy} className="stack">
        <Section n={1} title="Platforms">
          <div className="ad-field">
            <div className="where-list" role="group" aria-label="Platforms">{LIVE_NETWORKS.map((n) => {
              const ready = PUBLISH_NETWORKS.includes(n), t = targetOf(n);
              const note = !ready ? 'Coming soon' : t?.started ? 'Already started there' : !accounts[n].length ? 'Turn on ad creation first' : n === 'meta' ? 'Facebook and Instagram' : '';
              return (
                <label key={n} className={`where${form.targets[n] ? ' on' : ''}${ready ? '' : ' off'}`}>
                  <input className="form-check-input" type="checkbox" checked={!!form.targets[n]} disabled={!ready || !!t?.started || locked(n)} onChange={() => toggle(n)} />
                  <span><b>{networkName(n)}</b><small className="muted">{note}</small></span>
                </label>
              );
            })}</div>
            {!chosen.length && <small className="text-danger">Choose at least one platform.</small>}
          </div>
          <div className="idea-fields">
            <label className="wide">Name of the ad<input className="form-control" maxLength={DRAFT_LIMITS.name} value={form.name} onChange={(e) => change({ name: e.target.value })} placeholder="For example: Java batch – Hyderabad" /><small className="muted">People who see the ad do not see this name. It appears here and in your ad accounts.</small></label>
            <div className="wide ad-field"><span id="goal">What should people do?</span>
              <div className="seg big" role="group" aria-labelledby="goal">
                {([['leads', 'Fill in a lead form'], ['traffic', 'Visit a website']] as const).map(([id, l]) => (
                  <button key={id} type="button" aria-pressed={form.objective === id} onClick={() => change({ objective: id, creative: { ...c, cta: PUBLISH_CTAS[id].includes(c.cta) ? c.cta : 'LEARN_MORE' } })}>{l}</button>
                ))}
              </div>
            </div>
            {form.objective === 'traffic' && <label className="wide">Website address<input className="form-control" type="url" maxLength={1000} value={form.link} onChange={(e) => change({ link: e.target.value.trim() })} placeholder="https://" /></label>}
          </div>
          {m && <fieldset disabled={!metaOpen} className="where-part">
            <h3>For Meta</h3>
            <div className="idea-fields">
              <label>Ad account
                <select className="form-select" value={m.accountId ?? ''} onChange={(e) => part('meta', { accountId: e.target.value || null, pageId: '', pageName: '', leadFormId: '' })}>
                  <option value="" disabled>Choose an ad account</option>
                  {m.accountId && !account && <option value={m.accountId}>An account that is not available now</option>}
                  {accounts.meta.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
                </select>
              </label>
              <label>Facebook Page
                <select className="form-select" value={m.pageId} disabled={!pages.items} onChange={(e) => part('meta', { pageId: e.target.value, pageName: pages.items!.find((p) => p.id === e.target.value)?.name ?? '', leadFormId: '' })}>
                  <option value="">{pages.url && !pages.items && !pages.error ? 'Reading your Pages…' : 'Choose a Page'}</option>
                  {m.pageId && !pages.items?.some((p) => p.id === m.pageId) && <option value={m.pageId}>{m.pageName || m.pageId}</option>}
                  {pages.items?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {pages.error && <small className="text-danger" role="alert">{pages.error} <button type="button" className="btn btn-link p-0" onClick={pages.retry}>Try again</button></small>}
                {pages.items?.length === 0 && <small className="text-danger">Meta listed no Pages for this login.</small>}
              </label>
              {form.objective === 'leads' && <label className="wide">Lead form
                <select className="form-select" value={m.leadFormId} disabled={!forms.items} onChange={(e) => part('meta', { leadFormId: e.target.value })}>
                  <option value="">{!m.pageId ? 'Choose a Page first' : forms.url && !forms.items && !forms.error ? 'Reading the forms…' : 'Choose a lead form'}</option>
                  {m.leadFormId && !forms.items?.some((f) => f.id === m.leadFormId) && <option value={m.leadFormId}>Form {m.leadFormId}</option>}
                  {forms.items?.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                {forms.error && <small className="text-danger" role="alert">{forms.error} <button type="button" className="btn btn-link p-0" onClick={forms.retry}>Try again</button></small>}
                {forms.items?.length === 0 && <small className="text-danger">This Page has no active lead form. Make one in Meta first, then <button type="button" className="btn btn-link p-0" onClick={forms.retry}>look again</button>.</small>}
              </label>}
            </div>
          </fieldset>}
        </Section>

        <Section n={2} title="Budget and dates">
          <div className="idea-fields three">
            {chosen.map((n) => <label key={n}>Daily budget{chosen.length > 1 ? ` on ${shortName(n)}` : ''} ({accountOf(n)?.currency ?? 'INR'})<input className="form-control" inputMode="numeric" disabled={locked(n)} value={form.targets[n]!.budget} onChange={(e) => part(n, { budget: e.target.value.replace(/\D/g, '').slice(0, 8) })} placeholder="For example: 500" /></label>)}
            <label>First day<input className="form-control" type="date" min={today} value={form.startDate} onChange={(e) => change({ startDate: e.target.value })} /></label>
            <label><span>Last day <small className="muted">(optional)</small></span><input className="form-control" type="date" min={form.startDate || today} value={form.endDate ?? ''} onChange={(e) => change({ endDate: e.target.value || null })} /></label>
          </div>
          <p className="note" role="status">{total} {pending.length > 1 && 'That is all platforms together. '}A platform may spend more than the daily budget on some days and less on others.</p>
        </Section>

        <Section n={3} title="Audience">
          <div className="ad-field"><span>Cities</span>
            {editable && account && <Finder<PublishCityDto> label="Search for a city" placeholder="Search for a city, such as Hyderabad" url={`/publish/cities?account=${account.id}`} read={(d) => d.cities}
              show={(x) => [x.name, x.region, x.country].filter(Boolean).join(', ')}
              onPick={(x) => { if (!t.cities.some((y) => y.key === x.key)) aim({ cities: [...t.cities, { key: x.key, name: [x.name, x.region].filter(Boolean).join(', '), radius: 25 }] }); }} />}
            {t.cities.length > 0 && <ul className="city-list">{t.cities.map((x) => (
              <li key={x.key}><b>{x.name}</b>
                <select className="form-select w-auto" aria-label={`Distance around ${x.name}`} value={x.radius ?? ''} onChange={(e) => aim({ cities: t.cities.map((y) => (y.key === x.key ? { ...y, radius: e.target.value ? Number(e.target.value) : null } : y)) })}>
                  <option value="">The city only</option>
                  {[...new Set([...RADII, ...(x.radius ? [x.radius] : [])])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>+ {r} km</option>)}
                </select>
                <button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => aim({ cities: t.cities.filter((y) => y.key !== x.key) })}><X size={16} /></button>
              </li>))}</ul>}
          </div>
          <div className="idea-fields three">
            <label>Youngest age<select className="form-select" value={t.ageMin} onChange={(e) => { const v = Number(e.target.value); aim({ ageMin: v, ageMax: Math.max(v, t.ageMax) }); }}>{AGES.map((a) => <option key={a}>{a}</option>)}</select></label>
            <label>Oldest age<select className="form-select" value={t.ageMax} onChange={(e) => { const v = Number(e.target.value); aim({ ageMax: v, ageMin: Math.min(v, t.ageMin) }); }}>{AGES.map((a) => <option key={a} value={a}>{a === 65 ? '65 and over' : a}</option>)}</select></label>
            <label>Gender<select className="form-select" value={t.genders} onChange={(e) => aim({ genders: e.target.value as Form['targeting']['genders'] })}><option value="all">Everyone</option><option value="men">Men</option><option value="women">Women</option></select></label>
          </div>
          <div className="ad-field"><span>Languages <small className="muted">(optional)</small></span>
            <small className="muted">The language people use Facebook in. Many Telugu and Hindi speakers use it in English, so leave this empty unless you are sure.</small>
            {editable && account && <Finder<PublishLanguageDto> label="Search for a language" placeholder="Search for a language, such as Telugu" url={`/publish/languages?account=${account.id}`} read={(d) => d.languages} show={(x) => x.name}
              onPick={(x) => { if (!t.languages.some((y) => y.key === x.key)) aim({ languages: [...t.languages, x] }); }} />}
            {t.languages.length > 0 && <div className="filter-row">{t.languages.map((x) => <span key={x.key} className="chip">{x.name}<button type="button" aria-label={`Remove ${x.name}`} onClick={() => aim({ languages: t.languages.filter((y) => y.key !== x.key) })}><X size={14} /></button></span>)}</div>}
          </div>
          <label className="form-check form-switch ad-switch"><input className="form-check-input" type="checkbox" role="switch" checked={t.advantageAudience} onChange={(e) => aim({ advantageAudience: e.target.checked })} />
            <span className="form-check-label"><b>Advantage+ audience</b><small className="muted">Lets Meta show the ad beyond the ages and gender above when it expects better results. Off keeps to your choices.</small></span></label>
        </Section>

        <Section n={4} title="Ad">
          <div className="idea-fields">
            <label className="wide">Main text<textarea className="form-control" rows={6} maxLength={DRAFT_LIMITS.primaryText} value={c.primaryText} onChange={(e) => write({ primaryText: e.target.value })} /><Letters text={c.primaryText} max={DRAFT_LIMITS.primaryText} /></label>
            <label>Headline<input className="form-control" maxLength={DRAFT_LIMITS.headline} value={c.headline} onChange={(e) => write({ headline: e.target.value })} /><Letters text={c.headline} max={DRAFT_LIMITS.headline} /></label>
            <label><span>Description <small className="muted">(optional)</small></span><input className="form-control" maxLength={DRAFT_LIMITS.description} value={c.description} onChange={(e) => write({ description: e.target.value })} /><Letters text={c.description} max={DRAFT_LIMITS.description} /></label>
            <label>Button<select className="form-select" value={c.cta} onChange={(e) => write({ cta: e.target.value as typeof c.cta })}>
              {!ctas.includes(c.cta) && <option value={c.cta}>{CTA_LABEL[c.cta]} (not possible for this ad)</option>}
              {ctas.map((x) => <option key={x} value={x}>{CTA_LABEL[x]}</option>)}
            </select>{!ctas.includes(c.cta) && <small className="text-danger">Choose another button.</small>}</label>
            <div className="ad-field"><span>Picture or video</span>
              <input ref={file} type="file" className="visually-hidden" tabIndex={-1} aria-hidden accept="image/jpeg,image/png,video/mp4" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
              <div className="media-row">
                {editable && <Button variant="outline-secondary" onClick={() => file.current?.click()}><Upload size={16} aria-hidden /> {busy === 'upload' ? `Uploading ${sent}%` : draft?.creative.hasMedia ? 'Replace' : video ? 'Upload the video' : 'Upload'}</Button>}
                {draft?.creative.hasMedia && <span role="status"><CircleCheck size={16} className="text-success" aria-hidden /> {video ? 'Video' : 'Picture'} added</span>}
              </div>
              <small className="muted">JPG or PNG up to {MEDIA_LIMITS.image} MB, MP4 up to {MEDIA_LIMITS.video} MB. It is also saved in your ad account's media library at Meta, for the preview.</small>
            </div>
          </div>
          {/\[[^\]]+\]/.test(`${c.primaryText} ${c.headline} ${c.description}`) && <p className="alert alert-warning mt-3 mb-0">Fill in the parts in [square brackets] before you approve.</p>}
        </Section>
      </fieldset>

      <div className="stack mt-3">
        <Section n={5} title={editable ? 'Preview and approve' : 'Preview'}>
          {chosen.length > 1 && <div className="seg mb-3" role="group" aria-label="Platform to preview">{chosen.map((n) => <button key={n} type="button" aria-pressed={view === n} disabled={!!busy} onClick={() => { setShown(n); setFrame(null); }}>{shortName(n)}</button>)}</div>}
          {frame ? <div className="preview-box"><iframe title="Preview of the ad" src={frame.url} width={frame.width} height={Math.max(frame.height, video ? 820 : 620)} sandbox="allow-scripts allow-same-origin allow-popups" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" /></div>
            : <div className="preview-box"><div className="text-center">
              {busy === 'preview' ? <p role="status"><span className="spinner-border spinner-border-sm me-2" aria-hidden />Asking {shortName(view)} for the preview. A new video can take a few minutes.</p> : <p className="muted">See the ad as {shortName(view)} will show it.</p>}
              <Button variant="outline-secondary" disabled={!!busy || !chosen.length || !!(draft && isBusy(draft))} onClick={preview}><Eye size={16} aria-hidden /> Show preview</Button>
            </div></div>}
          {errors.length > 0 && <div className="alert alert-danger mt-3 mb-0" role="alert">{errors.length === 1 ? errors[0] : <><b>Before this ad can be created:</b><ul className="mb-0">{errors.map((e) => <li key={e}>{e}</li>)}</ul></>}</div>}
          {editable && <div className="ad-send">
            <Button disabled={!!busy} onClick={askApprove}><Rocket size={16} aria-hidden /> {again ? 'Try again (paused)' : 'Approve and create (paused)'}</Button>
            <Button variant="outline-secondary" disabled={!!busy || (!dirty && !!draft)} onClick={() => run('save', async () => { await save(); if (alive.current) setSaved(true); })}><Save size={16} aria-hidden /> {busy === 'save' ? 'Saving…' : 'Save draft'}</Button>
            <small className="muted" role="status">{saved && !dirty ? 'Saved.' : dirty && draft ? 'You have changes that are not saved.' : ''}</small>
            <span className="made-where ms-auto">{(draft?.targets ?? []).map((x) => { const [label, tone] = statusOf(x); return <span key={x.network} className={`pill ${tone}`}>{draft!.targets.length > 1 ? `${shortName(x.network)}: ` : ''}{label}</span>; })}</span>
          </div>}
        </Section>
      </div>

      <Modal show={asking} onHide={() => busy !== 'approve' && setAsking(false)} centered aria-labelledby="ask-title">
        <Modal.Header closeButton><Modal.Title id="ask-title">Create this ad?</Modal.Title></Modal.Header>
        <Modal.Body>
          <dl className="ask-list">
            {pending.map((n) => <div key={n}><dt>{shortName(n)}</dt><dd><b>{whole(form.targets[n]!.budget) ? `${money(whole(form.targets[n]!.budget), accountOf(n)?.currency ?? 'INR')} a day` : 'No budget set'}</b><br />{[accountOf(n)?.name ?? 'No ad account', form.targets[n]!.pageName].filter(Boolean).join(' · ')}</dd></div>)}
            <div><dt>Total</dt><dd>{total}</dd></div>
            <div><dt>Dates</dt><dd>{form.startDate ? shortDate(form.startDate) : 'Not set'} {form.endDate ? `to ${shortDate(form.endDate)}` : 'with no end date'}</dd></div>
          </dl>
          <p className="mb-0">Puppy creates everything <b>paused</b>. Nothing is spent until you turn it on{pending.length ? ` on ${names(pending)}` : ''}.</p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" disabled={busy === 'approve'} onClick={() => setAsking(false)}>Not yet</Button>
          <Button disabled={busy === 'approve'} onClick={approve}>{busy === 'approve' ? 'Checking…' : 'Yes, create it paused'}</Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
