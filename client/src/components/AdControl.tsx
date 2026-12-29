import { controlFor, type ControlDto, type ControlLevel } from '@puppy/shared';
import { Pause, Play, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { errorText, http } from '../lib/api';
import { money, readable } from '../lib/format';

export interface ControlTarget { level: ControlLevel; key: string; name: string; action: 'pause' | 'restart' }
const WORD: Record<ControlLevel, string> = { campaign: 'campaign', adset: 'ad set', ad: 'ad' };

/** Pause or Restart, whichever fits the state now. Nothing when its ad set or campaign decides, or Meta closed it. */
export function ControlButton({ level, item, onOpen }: { level: ControlLevel; item: { key: string; name: string; status: string; canControl: boolean }; onOpen: (t: ControlTarget) => void }) {
  const action = item.canControl ? controlFor(item.status) : null;
  if (!action) return null;
  const Icon = action === 'pause' ? Pause : Play, label = action === 'pause' ? 'Pause' : 'Restart';
  return <Button size="sm" variant="outline-secondary" className="control-btn" onClick={() => onOpen({ level, key: item.key, name: item.name, action })} aria-label={`${label} ${item.name}`}><Icon size={14} aria-hidden /> {label}</Button>;
}

function budgetLine(c: ControlDto): string {
  const parts = [c.dailyBudget && `${money(c.dailyBudget, c.currency)} a day`, c.totalBudget && `${money(c.totalBudget, c.currency)} in total`].filter(Boolean).join(' and ');
  if (!parts) return 'Meta did not report a budget. Check it in Ads Manager.';
  if (c.budgetOn === c.level) return `Up to ${parts}`;
  return c.level === 'campaign' ? `Up to ${parts}, across its ad sets` : `Shares its ${WORD[c.budgetOn!]}’s budget of ${parts}`;
}

/** Asks Meta for the current state first, so the owner decides on what is true now, not on the last update. */
export function ControlDialog({ target, onClose, onDone }: { target: ControlTarget | null; onClose: () => void; onDone: (message: string) => void }) {
  const [now, setNow] = useState<ControlDto | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!target) return;
    let live = true;
    setNow(null);
    setError('');
    http.get<ControlDto>('/ad-control', { params: { level: target.level, key: target.key } })
      .then((r) => { if (live) setNow(r.data); }, (e) => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [target]);
  if (!target) return null;
  const { level, action } = target, pausing = action === 'pause', what = WORD[level];
  const name = now?.name || target.name;
  // Someone may have changed it at Meta since the last update.
  const already = !!now && now.state === (pausing ? 'paused' : 'on');
  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await http.post<{ status: string }>('/ad-control', { level, key: target.key, action });
      const waits = !pausing && data.status !== 'ACTIVE' ? ` Meta shows it as "${readable(data.status)}" for now.` : '';
      onDone(already ? `"${name}" was already ${pausing ? 'paused' : 'on'} at Meta. Puppy now shows that.` : `${pausing ? 'Paused' : 'Restarted'} "${name}".${waits}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal show onHide={() => { if (!busy) onClose(); }} centered aria-labelledby="control-title">
      <Modal.Header closeButton={!busy}><Modal.Title id="control-title" as="h2">{pausing ? 'Pause' : 'Restart'} this {what}?</Modal.Title></Modal.Header>
      <Modal.Body>
        <p className="control-name"><b>{name}</b>{now && <small className="muted">{now.account} · {readable(now.status)} at Meta</small>}</p>
        {!now && !error && <p role="status"><span className="spinner-border spinner-border-sm" aria-hidden /> Checking its current state at Meta…</p>}
        {now?.state === 'closed' ? <p>This {what} is archived or deleted at Meta, so it cannot be changed.</p>
          : already ? <p>It is already {pausing ? 'paused' : 'on'} at Meta. Puppy will update what it shows.</p>
          : now && (pausing
            ? <p>It stops showing{level === 'ad' ? '' : level === 'adset' ? ', with every ad in it' : ', with every ad set and ad in it'}. You can restart it at any time. A few more views may still be charged while Meta stops it.</p>
            : <>
              <p>It can start spending straight away, and Meta charges you directly.</p>
              <p className="control-budget"><span className="muted">Budget</span><b>{budgetLine(now)}</b></p>
            </>)}
        {!already && !pausing && now?.warnings.map((w) => <p key={w} className="control-warn"><TriangleAlert size={17} aria-hidden /><span>{w}</span></p>)}
        {error && <div className="alert alert-danger mb-0" role="alert">{error}</div>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" disabled={busy} onClick={onClose}>{now?.state === 'closed' ? 'Close' : 'Cancel'}</Button>
        {now && now.state !== 'closed' && <Button disabled={busy} onClick={send}>{busy ? 'Sending to Meta…' : already ? 'Update Puppy' : pausing ? `Pause ${what}` : `Restart ${what}`}</Button>}
      </Modal.Footer>
    </Modal>
  );
}
