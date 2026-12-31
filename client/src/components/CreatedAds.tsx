import type { AdDraftDto, ConnectionDto, DraftTargetDto } from '@puppy/shared';
import { ArrowUpRight, Pencil, SlidersHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { errorText, http, useApi, usePolling } from '../lib/api';
import { canDelete, canEdit, isBusy, managerLink, shortName, statusOf } from '../lib/drafts';
import { ago, money } from '../lib/format';
import { ManageAd } from './ManageAd';

const FIRST = 10;

/** Ads made in Puppy, from the first draft to each platform's answer. */
export function CreatedAds() {
  const { data, error, reload } = useApi<{ drafts: AdDraftDto[] }>('/drafts');
  const connections = useApi<ConnectionDto[]>('/connections');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [managing, setManaging] = useState<{ name: string; target: DraftTargetDto } | null>(null);
  const drafts = data?.drafts ?? [];
  usePolling(drafts.some(isBusy), reload, 4000);
  const accounts = new Map((connections.data ?? []).flatMap((c) => c.accounts).map((a) => [a.id, a]));
  const remove = async (d: AdDraftDto) => {
    if (!window.confirm(`Delete the draft "${d.name}"?`)) return;
    setBusy(true);
    try { await http.delete(`/drafts/${d.id}`); await reload(); } catch (e) { window.alert(errorText(e)); } finally { setBusy(false); }
  };
  if (error && !data) return <div className="alert alert-warning" role="alert">Your drafts could not be loaded. {error}</div>;
  if (!data) return <div className="panel empty"><div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div></div>;
  if (!drafts.length) return <div className="panel empty"><p>No ads yet. Start with a new ad, or create one from an approved idea on the Ad ideas page.</p><Link className="btn btn-primary" to="/create/new">New ad</Link></div>;
  return (
    <section className="panel" aria-labelledby="made-title">
      <div className="panel-head"><h2 id="made-title">Drafts and created ads</h2><small className="muted">{drafts.length}</small></div>
      <ul className="made-list">
        {(all ? drafts : drafts.slice(0, FIRST)).map((d) => {
          const spend = d.targets.filter((t) => t.dailyBudget > 0).map((t) => `${money(t.dailyBudget, accounts.get(t.accountId ?? '')?.currency ?? 'INR')} a day${d.targets.length > 1 ? ` on ${shortName(t.network)}` : ''}`);
          return (
            <li key={d.id}>
              <div className="made-main">
                <Link to={`/create/new/${d.id}`}><b>{d.name}</b></Link>
                <small className="muted">{[...spend, `by ${d.createdBy}`, ago(d.approvedAt ?? d.createdAt)].join(' · ')}</small>
              </div>
              <ul className="made-where">{d.targets.map((t) => {
                const [label, tone] = statusOf(t);
                const account = accounts.get(t.accountId ?? '');
                const open = t.adId && account && !t.removed ? managerLink(t.network, account, t.adId) : null;
                const why = t.removed ? null : t.status === 'rejected' ? t.reviewNote ?? 'No reason was given. Open the ad there to see more.' : t.error ?? t.reviewNote;
                return (
                  <li key={t.network}>
                    <b>{shortName(t.network)}</b><span className={`pill ${tone}`}>{label}</span>
                    {open && <a href={open.url} target="_blank" rel="noreferrer">{open.name} <ArrowUpRight size={14} aria-hidden /></a>}
                    {why && <small className={tone === 'bad' || tone === 'warn' ? 'bad' : 'muted'}>{why}</small>}
                  </li>
                );
              })}{!d.targets.length && <li className="muted">No platform chosen</li>}</ul>
              <div className="made-actions">
                {d.targets.filter((t) => t.adId && t.accountId && accounts.has(t.accountId) && !t.removed).map((t) => <Button key={t.network} size="sm" variant="outline-secondary" onClick={() => setManaging({ name: d.name, target: t })} aria-label={`Manage ${d.name} on ${shortName(t.network)}`}><SlidersHorizontal size={14} aria-hidden /> Manage{d.targets.length > 1 && ` on ${shortName(t.network)}`}</Button>)}
                {canEdit(d) && <Link className="btn btn-sm btn-outline-secondary" to={`/create/new/${d.id}`}><Pencil size={14} aria-hidden /> {d.targets.some((t) => t.status === 'failed') ? 'Fix' : 'Continue'}</Link>}
                {canDelete(d) && <Button size="sm" variant="outline-danger" disabled={busy} onClick={() => remove(d)} aria-label={`Delete ${d.name}`}><Trash2 size={14} aria-hidden /></Button>}
              </div>
            </li>
          );
        })}
      </ul>
      {managing && <ManageAd {...managing} onClose={() => { setManaging(null); void reload(); }} />}
      {drafts.length > FIRST && <button className="btn btn-link p-0 mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${drafts.length}`}</button>}
    </section>
  );
}
