import { CTA_LABEL, type AdDraftDto, type AdIdea, type IdeaBrief, type IdeaLanguage, type IdeasDto, type IdeaSetDto, type IdeaStatus } from '@puppy/shared';
import { AlertTriangle, Check, Copy, Rocket, Sparkles, Undo2, X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from 'react-bootstrap';
import { Link, useNavigate } from 'react-router-dom';
import { errorText, http, usePolling } from '../lib/api';
import { ago, count } from '../lib/format';

/** The same limits as the server. A box shows its count near the limit, so nothing is cut without the owner seeing it. */
const LIMIT = { product: 200, offer: 1500, city: 150, notes: 3000 } as const;
function Left({ text, max }: { text: string; max: number }) {
  return text.length > max * 0.8 ? <small className={text.length >= max ? 'text-danger' : 'muted'}>{text.length} / {max} letters{text.length >= max ? ': the rest is cut' : ''}</small> : null;
}

const LANGS: [IdeaLanguage, string][] = [['en', 'English'], ['te', 'Telugu'], ['hi', 'Hindi'], ['mixed', 'English with Telugu or Hindi words']];
const LANG_NAME = Object.fromEntries(LANGS) as Record<IdeaLanguage, string>;
const FORMAT_NAME: Record<AdIdea['format'], string> = { image: 'Picture', carousel: 'Carousel', video: 'Video' };
const STATUS: Record<IdeaStatus, [string, string]> = { new: ['New', 'quiet'], approved: ['Approved', 'good'], rejected: ['Rejected', 'warn'] };

function Brief({ data, onSent }: { data: IdeasDto; onSent: () => void }) {
  const [brief, setBrief] = useState<IdeaBrief>({ product: '', offer: '', city: '', language: 'en', notes: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof IdeaBrief) => (e: { target: { value: string } }) => setBrief({ ...brief, [k]: e.target.value });
  const writing = data.sets.some((s) => s.state === 'writing');

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (brief.product.trim().length < 2) return setError('Say what you want to promote.');
    setBusy(true); setError('');
    try { await http.post('/ideas', brief); onSent(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };

  const b = data.basis;
  return (
    <form className="panel idea-brief" onSubmit={send}>
      <h2>What should Claude write ads for?</h2>
      <div className="idea-fields">
        <label className="wide">What are you promoting?<input className="form-control" required maxLength={LIMIT.product} value={brief.product} onChange={set('product')} placeholder="For example: Full Stack Java course, offline and online" /><Left text={brief.product} max={LIMIT.product} /></label>
        <label className="wide"><span>Fees, offer and facts Claude may use <small className="muted">(optional)</small></span><input className="form-control" maxLength={LIMIT.offer} value={brief.offer} onChange={set('offer')} placeholder="For example: ₹35,000, EMI available, 4 months, new batch on 5 January" /><Left text={brief.offer} max={LIMIT.offer} /></label>
        <label><span>City or area <small className="muted">(optional)</small></span><input className="form-control" maxLength={LIMIT.city} value={brief.city} onChange={set('city')} placeholder="For example: Hyderabad, Ameerpet" /></label>
        <label>Language of the ads<select className="form-select" value={brief.language} onChange={set('language')}>{LANGS.map(([id, l]) => <option key={id} value={id}>{l}</option>)}</select></label>
        <label className="wide"><span>Anything else <small className="muted">(optional)</small></span><textarea className="form-control" rows={4} maxLength={LIMIT.notes} value={brief.notes} onChange={set('notes')} placeholder="For example: who the ads are for, what to stress, what to avoid" /><Left text={brief.notes} max={LIMIT.notes} /></label>
      </div>
      <p className="note">
        Claude only uses facts you give here. Where a fact would help, it leaves a gap like [batch date] for you to fill in.
        {b && <> It reads {count(b.winners)} winning competitor ads out of {count(b.competitorAds)}, and {b.ownAds ? `your ${b.ownAds} Facebook ads with the cheapest leads` : 'none of your own ads (none had 3 or more leads in the last 90 days)'}.</>}
        {' '}It takes 1 to 3 minutes and costs about ₹15 to ₹30 on your Anthropic account.
      </p>
      {b && !b.winners && !b.ownAds && <p className="alert alert-warning mt-3 mb-0">Claude has no winning ads to learn from yet, so the ideas will be general. <Link to="/competitors">Follow competitors</Link> first for better ideas.</p>}
      {error && <p className="text-danger small mt-3 mb-0" role="alert">{error}</p>}
      <div className="idea-send">
        <Button type="submit" disabled={busy || writing || data.left === 0}><Sparkles size={16} aria-hidden /> {writing ? 'Claude is writing…' : 'Write 4 ideas'}</Button>
        <small className="muted">{data.left} of {data.perDay} left today</small>
      </div>
    </form>
  );
}

/** Seconds become "0–3 s", "3–8 s" so an editor can cut to them. */
function Scenes({ idea }: { idea: AdIdea }) {
  let at = 0;
  const label = (i: number) => {
    if (idea.format === 'image') return 'Picture';
    if (idea.format === 'carousel') return `Card ${i + 1}`;
    const from = at; at += idea.scenes[i]!.seconds;
    return `${from}–${at} s`;
  };
  return (
    <details className="idea-scenes">
      <summary>{idea.format === 'video' ? `Video script, ${idea.scenes.reduce((s, x) => s + x.seconds, 0)} seconds` : idea.format === 'carousel' ? `${idea.scenes.length} cards for the designer` : 'Brief for the designer'}</summary>
      <ol>
        {idea.scenes.map((s, i) => (
          <li key={i}>
            <b className="idea-time">{label(i)}</b>
            <span>
              {s.shows && <span>{s.shows}</span>}
              {s.onScreen && <span><small className="muted">Words on {idea.format === 'video' ? 'screen' : 'it'}:</small> “{s.onScreen}”</span>}
              {s.voiceover && <span><small className="muted">Voice:</small> “{s.voiceover}”</span>}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function IdeaCard({ set, idea, n, owner, canCreate, onChange }: { set: IdeaSetDto; idea: AdIdea; n: number; owner: boolean; canCreate: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const mark = async (status: IdeaStatus) => {
    setBusy(true);
    try { await http.patch(`/ideas/${set.id}/${n}`, { status }); onChange(); } catch (e) { window.alert(errorText(e)); } finally { setBusy(false); }
  };
  const navigate = useNavigate();
  const create = async () => {
    setBusy(true);
    try { navigate(`/create/new/${(await http.post<AdDraftDto>('/drafts', { ideaSetId: set.id, n })).data.id}`); } catch (e) { window.alert(errorText(e)); setBusy(false); }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText([idea.primaryText, '', idea.headline, idea.description, CTA_LABEL[idea.cta]].join('\n'));
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    } catch { window.alert('Your browser did not allow copying. Select the text and copy it instead.'); }
  };
  const [statusName, tone] = STATUS[idea.status];
  return (
    <article className={`idea ${idea.status}`}>
      <header className="idea-head">
        <h3>{idea.name}</h3>
        <span className={`pill ${tone}`}>{statusName}</span>
      </header>
      <div className="comp-tags"><span>{FORMAT_NAME[idea.format]}</span><span>{LANG_NAME[idea.language]}</span></div>
      <p className="idea-why"><b>Why it should work</b>{idea.why}</p>
      <div className="idea-ad" aria-label="How the ad reads">
        <p className="idea-text">{idea.primaryText}</p>
        <div className="idea-foot">
          <span><b>{idea.headline}</b>{idea.description && <small className="muted">{idea.description}</small>}</span>
          <span className="idea-cta">{CTA_LABEL[idea.cta]}</span>
        </div>
      </div>
      {idea.scenes.length > 0 && <Scenes idea={idea} />}
      {idea.careful && <p className="idea-careful"><AlertTriangle size={16} aria-hidden /><span><b>Before you publish:</b> {idea.careful}</span></p>}
      <div className="idea-actions">
        {owner && idea.status === 'new' && <>
          <Button size="sm" disabled={busy} onClick={() => mark('approved')}><Check size={15} aria-hidden /> Approve</Button>
          <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => mark('rejected')}><X size={15} aria-hidden /> Reject</Button>
        </>}
        {canCreate && idea.status === 'approved' && <Button size="sm" disabled={busy} onClick={create}><Rocket size={15} aria-hidden /> Create this ad</Button>}
        {owner && idea.status !== 'new' && <Button size="sm" variant="outline-secondary" disabled={busy} onClick={() => mark('new')}><Undo2 size={15} aria-hidden /> Undo</Button>}
        <Button size="sm" variant="outline-secondary" onClick={copy}><Copy size={15} aria-hidden /> {copied ? 'Copied' : 'Copy text'}</Button>
      </div>
    </article>
  );
}

function IdeaSet({ set, owner, canCreate, onChange }: { set: IdeaSetDto; owner: boolean; canCreate: boolean; onChange: () => void }) {
  const b = set.brief;
  const meta = [`by ${set.createdBy}`, ago(set.createdAt), LANG_NAME[b.language], b.city, set.cost != null && `cost $${set.cost.toFixed(2)}`].filter(Boolean).join(' · ');
  return (
    <section className="panel idea-set" aria-label={`Ideas for ${b.product}`}>
      <div className="panel-head">
        <h2>{b.product}</h2>
        <small className="muted">{meta}</small>
      </div>
      {(b.offer || b.notes) && <p className="muted small mt-n2">{[b.offer, b.notes].filter(Boolean).join(' · ')}</p>}
      {set.state === 'writing' && <p className="idea-wait"><span className="spinner-border spinner-border-sm text-primary" aria-hidden /> Claude is reading the ads and writing. This usually takes 1 to 3 minutes. You can leave this page.</p>}
      {set.state === 'failed' && <p className="alert alert-warning mb-0" role="alert">{set.error}</p>}
      {set.state === 'done' && <>
        <p className="muted small">Based on {count(set.basis.winners)} winning competitor ads and {set.basis.ownAds ? `${set.basis.ownAds} of your best ads` : 'none of your own ads'}.</p>
        <div className="idea-grid">{set.ideas.map((idea, i) => <IdeaCard key={i} set={set} idea={idea} n={i} owner={owner} canCreate={canCreate} onChange={onChange} />)}</div>
      </>}
    </section>
  );
}

export function IdeasPage({ owner, admin, canCreate }: { owner: boolean; admin: boolean; canCreate: boolean }) {
  const [data, setData] = useState<IdeasDto | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async (light = false) => {
    try {
      const res = await http.get<IdeasDto>('/ideas', { params: light ? { basis: 0 } : {} });
      // A light answer leaves out what Claude reads, so the last one is kept.
      setData((old) => ({ ...res.data, basis: res.data.basis ?? old?.basis ?? null }));
      setError('');
    } catch (e) { setError(errorText(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const writing = !!data?.sets.some((s) => s.state === 'writing');
  const poll = useCallback(() => void load(true), [load]);
  usePolling(writing, poll, 5000);

  if (!data) {
    return <div className="page"><div className="panel empty">{error ? <><p>{error}</p><Button onClick={() => load()}>Try again</Button></> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div></div>;
  }
  const approved = data.sets.reduce((s, x) => s + x.ideas.filter((i) => i.status === 'approved').length, 0);
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Ad ideas</h1><p className="muted">Claude studies the competitor ads that keep running and your own ads with the cheapest leads, then writes ideas for you to approve. {canCreate ? 'You can create an approved idea as an ad. It is created paused, and spends nothing until you turn it on in Ads Manager.' : 'Nothing is published from here.'}{approved > 0 && ` ${approved} approved so far.`}</p></div>
      </header>
      {!data.ready ? (
        <div className="panel empty">
          <Sparkles size={30} aria-hidden className="text-primary" />
          <p>AI ideas need an Anthropic key.</p>
          {admin ? <Link className="btn btn-primary" to="/setup">Add it on the Setup page</Link> : <p className="muted">Ask the person who runs Puppy to add it on the Setup page.</p>}
        </div>
      ) : <>
        {owner ? <Brief data={data} onSent={() => load()} /> : <p className="muted">Only the owner can ask Claude for ideas.</p>}
        {data.sets.map((s) => <IdeaSet key={s.id} set={s} owner={owner} canCreate={canCreate} onChange={() => load(true)} />)}
        {!data.sets.length && <p className="muted text-center mt-4">No ideas yet. Fill in what you want to promote and ask Claude.</p>}
      </>}
    </div>
  );
}
