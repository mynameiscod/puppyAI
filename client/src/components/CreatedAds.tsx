import type { AdDraftDto, ConnectionDto } from '@puppy/shared';
import { ArrowUpRight, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { adsManagerLink, canEdit, DRAFT_STATUS, isBusy } from '../lib/drafts';
import { ago, money } from '../lib/format';

const FIRST = 5;

/** Ads made in Puppy, from the first draft to Meta's answer. Shows nothing until there is one. */
export function CreatedAds() {
  const { data, error, reload } = useApi<{ drafts: AdDraftDto[] }>('/drafts');
  const connections = useApi<ConnectionDto[]>('/connections');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const drafts = data?.drafts ?? [];
  usePolling(drafts.some(isBusy), reload, 4000);
  const accounts = new Map((connections.data ?? []).flatMap((c) => c.accounts).map((a) => [a.id, a]));
  const remove = async (d: AdDraftDto) => {
    if (!window.confirm(`Delete the draft "${d.name}"?`)) return;
    setBusy(true);
    try { await http.delete(`/drafts/${d.id}`); await reload(); } catch (e) { window.alert(errorText(e)); } finally { setBusy(false); }
  };
  if (error && !data) return <div className="alert alert-warning" role="alert">Your drafts could not be loaded. {error}</div>;
  if (!drafts.length) return null;
  return (
    <section className="panel" aria-labelledby="made-title">
      <div className="panel-head"><h2 id="made-title">Drafts and created ads</h2><small className="muted">{drafts.length}</small></div>
      <ul className="made-list">
        {(all ? drafts : drafts.slice(0, FIRST)).map((d) => {
          const [label, tone] = d.removed ? ['Removed at Meta', 'quiet'] as const : DRAFT_STATUS[d.status];
          const account = d.accountId ? accounts.get(d.accountId) : undefined;
          const why = d.removed ? null : d.status === 'rejected' ? d.reviewNote ?? 'Meta gave no reason. Open the ad in Ads Manager to see more.' : d.error ?? d.reviewNote;
          return (
            <li key={d.id}>
              <div className="made-main">
                <Link to={`/ads/new/${d.id}`}><b>{d.name}</b></Link>
                <small className="muted">{[account?.name, d.dailyBudget > 0 && `${money(d.dailyBudget, account?.currency ?? 'INR')} a day`, `by ${d.createdBy}`, ago(d.publishedAt ?? d.createdAt)].filter(Boolean).join(' · ')}</small>
                {why && <small className={tone === 'bad' || tone === 'warn' ? 'bad' : 'muted'}>{why}</small>}
              </div>
              <span className={`pill ${tone}`}>{label}</span>
              <div className="made-actions">
                {canEdit(d) && <Link className="btn btn-sm btn-outline-secondary" to={`/ads/new/${d.id}`}><Pencil size={14} aria-hidden /> {d.status === 'failed' ? 'Fix' : 'Continue'}</Link>}
                {d.status === 'draft' && <Button size="sm" variant="outline-danger" disabled={busy} onClick={() => remove(d)} aria-label={`Delete ${d.name}`}><Trash2 size={14} aria-hidden /></Button>}
                {d.adId && account && !d.removed && <a className="btn btn-sm btn-outline-secondary" href={adsManagerLink(account, d.adId)} target="_blank" rel="noreferrer">Open in Ads Manager <ArrowUpRight size={14} aria-hidden /></a>}
              </div>
            </li>
          );
        })}
      </ul>
      {drafts.length > FIRST && <button className="btn btn-link p-0 mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${drafts.length}`}</button>}
    </section>
  );
}
