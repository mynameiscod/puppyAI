import { CHATGPT_LIMITS, MEDIA_LIMITS, type ControlLevel, type EditChanges, type EditDto } from '@puppy/shared';
import { CircleCheck, Pencil, TriangleAlert, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { errorText, http } from '../lib/api';
import { PlacePicker } from './Finder';

export interface EditTarget { level: ControlLevel; key: string; name: string }
const WORD = { campaign: 'campaign', adset: 'ad group', ad: 'ad' } as const;
const PLACE = 'ChatGPT Ads';
const BID = { click: 'Average cost for each click', conversion: 'Average cost for each conversion', thousand: 'Bid for 1,000 views' } as const;

/** Only for ChatGPT Ads: the others are edited in their own ads manager for now. */
export function EditButton({ level, item, onOpen }: { level: ControlLevel; item: { key: string; name: string; canEdit: boolean }; onOpen: (t: EditTarget) => void }) {
  if (!item.canEdit) return null;
  return <Button size="sm" variant="outline-secondary" className="control-btn" onClick={() => onOpen({ level, key: item.key, name: item.name })} aria-label={`Edit ${item.name}`}><Pencil size={14} aria-hidden /> Edit</Button>;
}

interface Form { name: string; dailyBudget: string; totalBudget: string; endDate: string; places: EditDto['places']; hints: string; bid: string; title: string; body: string; link: string; fileId: string }
const n = (v: number | null | undefined) => (v ? String(v) : '');
const formOf = (d: EditDto): Form => ({
  name: d.name, dailyBudget: n(d.dailyBudget), totalBudget: n(d.totalBudget), endDate: d.endDate ?? '', places: d.places, hints: d.hints.join('\n'), bid: n(d.bid?.amount),
  title: d.card?.title ?? '', body: d.card?.body ?? '', link: d.card?.link ?? '', fileId: '',
});
export const linesOf = (text: string) => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];

/** Only what the owner changed is sent, so everything else stays as it is at OpenAI. */
function changesOf(f: Form, d: EditDto): EditChanges {
  const was = formOf(d), out: EditChanges = {};
  const put = <K extends keyof EditChanges>(k: K, differs: boolean, value: EditChanges[K]) => { if (differs) out[k] = value; };
  for (const k of ['name', 'title', 'body', 'link', 'fileId'] as const) put(k, f[k].trim() !== was[k].trim(), f[k].trim());
  for (const k of ['dailyBudget', 'totalBudget', 'bid'] as const) put(k, f[k] !== was[k], Number(f[k]) || 0);
  put('endDate', f.endDate !== was.endDate, f.endDate || null);
  put('places', f.places.map((p) => p.id).join() !== was.places.map((p) => p.id).join(), f.places);
  put('hints', linesOf(f.hints).join('\n') !== linesOf(was.hints).join('\n'), linesOf(f.hints));
  return out;
}

export function EditDialog({ target, onClose, onDone }: { target: EditTarget | null; onClose: () => void; onDone: (message: string) => void }) {
  const [now, setNow] = useState<EditDto | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'picture'>('');
  const file = useRef<HTMLInputElement>(null);
  const open = useRef(target);
  open.current = target;
  useEffect(() => {
    if (!target) return;
    let live = true;
    setNow(null); setForm(null); setError(''); setWarning('');
    http.get<EditDto>('/ad-control/edit', { params: { level: target.level, key: target.key } })
      .then((r) => { if (live) { setNow(r.data); setForm(formOf(r.data)); } }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [target]);
  if (!target) return null;
  const { level } = target, what = WORD[level], accountId = target.key.split(':')[0]!;
  const set = (next: Partial<Form>) => { setForm((f) => f && { ...f, ...next }); setError(''); setWarning(''); };
  const amount = (v: string) => v.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 10);
  const changes = now && form ? changesOf(form, now) : {};
  const changed = Object.keys(changes).length > 0, closed = now?.state === 'closed';
  const redo = level === 'ad' && (['title', 'body', 'link', 'fileId'] as const).some((k) => k in changes);
  const send = async () => {
    setBusy('save'); setError('');
    try {
      const { data } = await http.put<{ warning?: string }>('/ad-control/edit', { level, key: target.key, rev: now!.rev, changes, ...(warning && { sure: true }) });
      if (data.warning) setWarning(data.warning);
      else onDone(`Saved the ${what} "${changes.name ?? now!.name}" at ${PLACE}.${redo ? ' OpenAI is reviewing the ad again.' : ''}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  };
  const upload = async (picked: File) => {
    if (picked.size > MEDIA_LIMITS.image * 1024 * 1024) return setError(`Pictures can be up to ${MEDIA_LIMITS.image} MB.`);
    setBusy('picture'); setError('');
    try {
      const { data } = await http.post<{ fileId: string }>(`/drafts/picture?account=${accountId}`, picked, { headers: { 'Content-Type': 'application/octet-stream' } });
      if (open.current === target) set({ fileId: data.fileId });
    } catch (e) { setError(errorText(e)); } finally { setBusy(''); }
  };
  return (
    <Modal show onHide={() => { if (!busy) onClose(); }} centered backdrop={changed ? 'static' : true} aria-labelledby="edit-title">
      <Modal.Header closeButton={!busy}><Modal.Title id="edit-title" as="h2">Edit this {what}</Modal.Title></Modal.Header>
      <Modal.Body>
        <p className="control-name"><b>{now?.name ?? target.name}</b>{now && <small className="muted">{now.account} · {now.state === 'on' ? 'On' : now.state === 'paused' ? 'Paused' : 'Archived'} at {PLACE}</small>}</p>
        {!now && !error && <p role="status"><span className="spinner-border spinner-border-sm" aria-hidden /> Reading it from {PLACE}…</p>}
        {closed && <p className="mb-0">This {what} is archived at {PLACE}, so it cannot be changed.</p>}
        {now && form && !closed && <fieldset disabled={!!busy} className="idea-fields">
          <label className="wide">Name<input className="form-control" maxLength={200} value={form.name} onChange={(e) => set({ name: e.target.value })} /></label>
          {level === 'campaign' && <>
            {now.dailyBudget !== null && <label>Daily budget ({now.currency})<input className="form-control" inputMode="decimal" value={form.dailyBudget} onChange={(e) => set({ dailyBudget: amount(e.target.value) })} /></label>}
            {now.totalBudget !== null && <label>Total budget ({now.currency})<input className="form-control" inputMode="decimal" value={form.totalBudget} onChange={(e) => set({ totalBudget: amount(e.target.value) })} /></label>}
            <label><span>Last day <small className="muted">(optional)</small></span><input className="form-control" type="date" value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} /></label>
            <div className="wide ad-field"><span>Places</span>
              {!form.places.length && <small className="muted">No place is set, so OpenAI can show the ads in every country it serves.</small>}
              <PlacePicker accountId={accountId} places={form.places} onChange={(places) => set({ places })} /></div>
          </>}
          {level === 'adset' && <>
            <label className="wide">Topics, one on each line<textarea className="form-control" rows={6} value={form.hints} onChange={(e) => set({ hints: e.target.value })} /><small className="muted">What people are talking about when the ad should show. A guide for OpenAI, not exact keywords.</small></label>
            {now.bid ? <label className="wide">{BID[now.bid.kind]} ({now.currency})<input className="form-control" inputMode="decimal" value={form.bid} onChange={(e) => set({ bid: amount(e.target.value) })} /><small className="muted">{now.bid.fixed ? 'The most you bid.' : 'OpenAI aims for this average. A single one can cost more or less.'}</small></label>
              : <p className="wide muted mb-0">OpenAI sets the bids of this ad group itself, to get the most from the daily budget.</p>}
          </>}
          {level === 'ad' && (now.card ? <>
            <label className="wide">Title<input className="form-control" maxLength={CHATGPT_LIMITS.title} value={form.title} onChange={(e) => set({ title: e.target.value })} /><small className="muted">{form.title.length} / {CHATGPT_LIMITS.title} letters</small></label>
            <label className="wide">Text<textarea className="form-control" rows={3} maxLength={CHATGPT_LIMITS.body} value={form.body} onChange={(e) => set({ body: e.target.value })} /><small className="muted">{form.body.length} / {CHATGPT_LIMITS.body} letters</small></label>
            <label className="wide">Website address<input className="form-control" type="url" maxLength={2048} value={form.link} onChange={(e) => set({ link: e.target.value })} /></label>
            {now.card.pictures > 1 ? <p className="wide muted mb-0">This ad has {now.card.pictures} pictures. They can be changed in ChatGPT Ads Manager.</p> : <div className="wide ad-field"><span>Picture</span>
              <input ref={file} type="file" className="visually-hidden" tabIndex={-1} aria-hidden accept="image/jpeg,image/png" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
              <div className="media-row"><Button variant="outline-secondary" onClick={() => file.current?.click()}><Upload size={16} aria-hidden /> {busy === 'picture' ? 'Uploading…' : 'Choose a new picture'}</Button>
                {form.fileId ? <span role="status"><CircleCheck size={16} className="text-success" aria-hidden /> New picture ready to save</span> : <small className="muted">The current one stays unless you choose another.</small>}</div>
              <small className="muted">JPG or PNG, at least 640 × 640.</small></div>}
          </> : <p className="wide muted mb-0">This ad fills itself in from a product feed. Its text and picture can be changed in ChatGPT Ads Manager.</p>)}
        </fieldset>}
        {redo && <p className="control-warn mt-3 mb-0"><TriangleAlert size={17} aria-hidden /><span>OpenAI reviews the ad again after this change. It may not show until the review is done.</span></p>}
        {now?.state === 'on' && (changes.dailyBudget ?? 0) > (now.dailyBudget ?? 0) && <p className="control-warn mt-3 mb-0"><TriangleAlert size={17} aria-hidden /><span>This campaign is on, so it can spend the higher budget from today.</span></p>}
        {warning && <p className="control-warn mt-3 mb-0" role="alert"><TriangleAlert size={17} aria-hidden /><span>{warning} Choose Save anyway if that is what you want.</span></p>}
        {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" disabled={!!busy} onClick={onClose}>{closed ? 'Close' : 'Cancel'}</Button>
        {now && !closed && <Button disabled={!!busy || !changed} onClick={send}>{busy === 'save' ? `Saving at ${PLACE}…` : warning ? 'Save anyway' : 'Save'}</Button>}
      </Modal.Footer>
    </Modal>
  );
}
