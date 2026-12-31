import type { ControlDto, ControlLevel, DraftTargetDto } from '@puppy/shared';
import { useEffect, useState } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { errorText, http } from '../lib/api';
import { shortName } from '../lib/drafts';
import { ControlButton, ControlDialog, type ControlTarget } from './AdControl';
import { EditButton, EditDialog, type EditTarget } from './AdEdit';

const PARTS: [ControlLevel, 'campaignId' | 'adsetId' | 'adId', string][] = [['campaign', 'campaignId', 'Campaign'], ['adset', 'adsetId', 'Ad group'], ['ad', 'adId', 'Ad']];
const STATE = { on: 'On', paused: 'Paused', closed: 'Archived' } as const;

/** An ad made in Puppy. It has no numbers until it runs, so it is not on the Ads page yet. */
export function ManageAd({ name, target: t, onClose }: { name: string; target: DraftTargetDto; onClose: () => void }) {
  const [now, setNow] = useState<Partial<Record<ControlLevel, ControlDto | string>>>({});
  const [again, setAgain] = useState(0);
  const [control, setControl] = useState<ControlTarget | null>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [done, setDone] = useState('');
  const { network, accountId } = t;
  useEffect(() => {
    let live = true;
    setNow({});
    for (const [level, id] of PARTS) {
      if (!t[id]) continue;
      http.get<ControlDto>('/ad-control', { params: { level, key: `${accountId}:${t[id]}` } })
        .then((r) => { if (live) setNow((n) => ({ ...n, [level]: r.data })); }, (e) => { if (live) setNow((n) => ({ ...n, [level]: errorText(e) })); });
    }
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, t.campaignId, t.adsetId, t.adId, again]);
  const finish = (message: string) => { setControl(null); setEdit(null); setDone(message); setAgain((n) => n + 1); };
  return <>
    <Modal show={!control && !edit} onHide={onClose} centered aria-labelledby="manage-title">
      <Modal.Header closeButton><Modal.Title id="manage-title" as="h2">Manage on {shortName(network)}</Modal.Title></Modal.Header>
      <Modal.Body>
        <p>“{name}” has three switches. It runs only when all three are on.</p>
        {done && <div className="alert alert-success" role="status">{done}</div>}
        <ul className="manage-list">{PARTS.filter(([, id]) => t[id]).map(([level, id, label]) => {
          const is = now[level], key = `${accountId}:${t[id]}`;
          const item = { key, name: typeof is === 'object' ? is.name : name, canEdit: true, canControl: true, status: typeof is === 'object' ? { on: 'ACTIVE', paused: 'PAUSED', closed: '' }[is.state] : '' };
          return (
            <li key={level}>
              <span><b>{level === 'adset' && network === 'meta' ? 'Ad set' : label}</b><small className={typeof is === 'string' ? 'bad' : 'muted'}>{!is ? 'Checking…' : typeof is === 'string' ? is : STATE[is.state]}</small></span>
              <span className="made-actions"><ControlButton network={network} level={level} item={item} onOpen={setControl} />{!(typeof is === 'object' && is.state === 'closed') && <EditButton network={network} level={level} item={item} onOpen={setEdit} />}</span>
            </li>
          );
        })}</ul>
      </Modal.Body>
      <Modal.Footer><Button variant="outline-secondary" onClick={onClose}>Close</Button></Modal.Footer>
    </Modal>
    <ControlDialog target={control} onClose={() => setControl(null)} onDone={finish} />
    <EditDialog target={edit} onClose={() => setEdit(null)} onDone={finish} />
  </>;
}
