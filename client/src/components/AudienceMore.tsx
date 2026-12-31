import { DETAIL_KINDS, DETAILS_MOST, EDUCATION, placementProblem, PLACEMENTS, USUAL_PLACEMENTS, type AdDetailDto, type AdWhere, type AdWho, type Devices } from '@puppy/shared';
import { X } from 'lucide-react';
import { readable } from '../lib/format';
import { Finder } from './Finder';

const flip = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x]);

/** Where a Meta ad shows: Meta's own choice, or the owner's ticks. */
export function WherePicker({ where, goal, onChange }: { where: AdWhere; goal?: 'leads' | 'traffic'; onChange: (where: AdWhere) => void }) {
  const own = where.placements.length > 0, problem = placementProblem(where, goal);
  // An ad made elsewhere can have placements that are not in Puppy's list. They stay visible.
  const extra = where.placements.filter((p) => !PLACEMENTS.some((g) => g.positions.some(([id]) => p === `${g.platform}.${id}`)));
  const groups = [...PLACEMENTS.map((g) => ({ name: g.name, items: g.positions.map(([id, name]) => ({ id: `${g.platform}.${id}`, name })) })), ...(extra.length ? [{ name: 'Set in Meta', items: extra.map((id) => ({ id, name: readable(id.replace('.', ' ')) })) }] : [])];
  return <div className="stack-sm">
    <div className="seg big" role="group" aria-label="Placements">
      <button type="button" aria-pressed={!own} onClick={() => onChange({ ...where, placements: [] })}>Automatic</button>
      <button type="button" aria-pressed={own} onClick={() => { if (!own) onChange({ ...where, placements: USUAL_PLACEMENTS }); }}>Choose myself</button>
    </div>
    <small className="muted">{own ? 'The ad shows only in the places you tick.' : 'Meta shows the ad where it expects the best results. This usually costs least.'}</small>
    {own && <div className="tick-groups">{groups.map((g) => (
      <fieldset key={g.name}><legend>{g.name}</legend>{g.items.map((x) => (
        <label key={x.id} className="tick"><input type="checkbox" className="form-check-input" checked={where.placements.includes(x.id)} disabled={where.placements.length === 1 && where.placements[0] === x.id} onChange={() => onChange({ ...where, placements: flip(where.placements, x.id) })} />{x.name}</label>))}
      </fieldset>))}</div>}
    {problem && <p className="text-danger small mb-0" role="alert">{problem}</p>}
    <label className="device-pick">Devices<select className="form-select" value={where.devices} onChange={(e) => onChange({ ...where, devices: e.target.value as Devices })}><option value="all">Mobiles and computers</option><option value="mobile">Mobiles only</option><option value="desktop">Computers only</option></select></label>
  </div>;
}

const size = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
/** Interests, work, studies and the like, and the level of education. */
export function WhoPicker({ accountId, who, onChange }: { accountId: string | null; who: AdWho; onChange: (who: AdWho) => void }) {
  return <>
    <div className="ad-field"><span>Interests, work and studies <small className="muted">(optional)</small></span>
      {accountId && who.details.length < DETAILS_MOST && <Finder<AdDetailDto> label="Search for an interest, job title, field of study or behaviour" placeholder="Interest, job title, field of study or behaviour" url={`/publish/details?account=${accountId}`} read={(d) => d.details}
        show={(x) => [x.name, DETAIL_KINDS[x.kind], x.least !== null && x.most !== null && `${size.format(x.least)} to ${size.format(x.most)} people`].filter(Boolean).join(' · ')}
        onPick={({ id, name, kind }) => { if (!who.details.some((y) => y.id === id && y.kind === kind)) onChange({ ...who, details: [...who.details, { id, name, kind }] }); }} />}
      {who.details.length > 0 && <div className="filter-row">{who.details.map((x) => <span key={`${x.kind}:${x.id}`} className="chip">{x.name} <small>{DETAIL_KINDS[x.kind]}</small><button type="button" aria-label={`Remove ${x.name}`} onClick={() => onChange({ ...who, details: who.details.filter((y) => y !== x) })}><X size={14} /></button></span>)}</div>}
      <small className="muted">People who match any one of these see the ad. The numbers are Meta’s estimates for all countries it covers, not only your places.</small>
    </div>
    <details className="more-ticks" open={who.education.length > 0 || undefined}><summary>Education level <small className="muted">{who.education.length ? `(${who.education.length} chosen)` : '(optional)'}</small></summary>
      <div className="tick-row">{EDUCATION.map(([id, name]) => <label key={id} className="tick"><input type="checkbox" className="form-check-input" checked={who.education.includes(id)} onChange={() => onChange({ ...who, education: flip(who.education, id) })} />{name}</label>)}</div>
      <small className="muted">Only people who gave Meta one of these levels see the ad. Many people never fill it in, so this can make the audience much smaller.</small>
    </details>
  </>;
}
