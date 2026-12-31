import { CHATGPT_LIMITS, insideOf, insideText, MAX_PINCODES, pincodesIn, type EditCity, type PublishCityDto, type PublishPlaceDto } from '@puppy/shared';
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, http } from '../lib/api';
import { AreaMap } from './AreaMap';

/** Lets the owner paste a list of pincodes. `room` is how many more places fit. */
interface Many { accountId: string; room: number; onFound: (data: any) => void }
/** Looks things up at the ad platform while the owner types. A slow old answer never replaces a newer one. */
export function Finder<T>({ label, placeholder, url, read, show, onPick, many }: { label: string; placeholder: string; url: string; read: (data: any) => T[]; show: (item: T) => string; onPick: (item: T) => void; many?: Many }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<T[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const codes = many ? pincodesIn(text) : [], isList = codes.length > 1;
  const latest = useRef(many);
  latest.current = many;
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    setFound(null); setError('');
    // A pincode is often written as 500 038.
    const q = text.trim().replace(/^(\d{3}) (\d{3})$/, '$1$2');
    if (q.length < 2 || isList) return;
    let live = true;
    const t = setTimeout(() => {
      http.get(url, { params: { q } }).then((r) => { if (live) setFound(reader.current(r.data)); }, (e) => { if (live) setError(errorText(e)); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [text, url, isList]);
  const addAll = async () => {
    if (codes.length > MAX_PINCODES) return setError(`Add up to ${MAX_PINCODES} pincodes at once.`);
    if (codes.length > many!.room) return setError(`You can add ${many!.room} more ${many!.room === 1 ? 'place' : 'places'}.`);
    setAdding(true); setError('');
    try {
      const { data } = await http.get<{ missing: string[] }>('/publish/pincodes', { params: { account: many!.accountId, codes: codes.join(',') } });
      latest.current?.onFound(data); setMissing(data.missing); setText('');
    } catch (e) { setError(errorText(e)); } finally { setAdding(false); }
  };
  return (
    <div className="finder-box">
      <label className="search"><Search size={17} aria-hidden /><span className="visually-hidden">{label}</span>
        <input type="search" value={text} readOnly={adding} onChange={(e) => { setText(e.target.value); setMissing([]); }} placeholder={placeholder} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (isList && !adding) void addAll(); } }}
          onPaste={(e) => {
            // A one-line box would glue the lines of a list together.
            const pasted = e.clipboardData.getData('text');
            if (many && /[\r\n\t]/.test(pasted.trim())) { e.preventDefault(); setText([text.trim(), pasted.trim().replace(/[\s,;]+/g, ', ')].filter(Boolean).join(', ')); setMissing([]); }
          }} /></label>
      {isList && <button type="button" className="btn btn-outline-secondary btn-sm" disabled={adding} onClick={() => void addAll()}>{adding ? 'Looking them up…' : `Add ${codes.length} pincodes`}</button>}
      {missing.length > 0 && <p className="text-danger small mb-0" role="alert">Not found, so not added: {missing.join(', ')}.</p>}
      {error && <p className="text-danger small mb-0" role="alert">{error}</p>}
      {found && (found.length
        ? <ul className="finder-list" aria-label="Results">{found.map((item, i) => <li key={i}><button type="button" onClick={() => { onPick(item); setText(''); }}>{show(item)}</button></li>)}</ul>
        : <p className="muted small mb-0" role="status">Nothing found for “{text.trim()}”.</p>)}
    </div>
  );
}

const FIRST = 'Choose an ad account first. Then you can search for places here.';
const PASTE = 'To add several pincodes at once, paste them with commas or on separate lines.';
/** Where a ChatGPT ad shows. Without an account the places can be seen but not searched. */
export function PlacePicker({ accountId, places, onChange }: { accountId: string | null; places: PublishPlaceDto[]; onChange: (places: PublishPlaceDto[]) => void }) {
  return <>
    {accountId && places.length < CHATGPT_LIMITS.places && <Finder<PublishPlaceDto> label="Search for a place" placeholder="State, city, country or pincode" url={`/publish/places?account=${accountId}`} read={(d) => d.places} show={(x) => x.name}
      many={{ accountId, room: CHATGPT_LIMITS.places - places.length, onFound: (d: { places: PublishPlaceDto[] }) => onChange([...places, ...d.places.filter((x) => !places.some((y) => y.id === x.id))]) }}
      onPick={(x) => { if (!places.some((y) => y.id === x.id)) onChange([...places, x]); }} />}
    {accountId && places.length < CHATGPT_LIMITS.places && <small className="muted">{PASTE}</small>}
    {!accountId && !places.length && <small className="muted">{FIRST}</small>}
    {places.length > 0 && <ul className="city-list">{places.map((x) => (
      <li key={x.id}><b>{x.name}</b><button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => onChange(places.filter((y) => y.id !== x.id))}><X size={16} /></button></li>))}</ul>}
  </>;
}

const RADII = [17, 25, 40, 60, 80];
const WORD = { city: 'City', region: 'State', country: 'Country', zip: 'Pincode' } as const;
const WHOLE = { region: 'Whole state', country: 'Whole country', zip: 'Pincode' } as const;
const MOST = 250;
const same = (a: EditCity, b: EditCity) => a.key === b.key && a.kind === b.kind;
const picked = (x: PublishCityDto): EditCity => ({
  key: x.key, name: [x.name, x.kind === 'city' ? x.region : x.kind === 'zip' ? x.city || x.region : x.country].filter(Boolean).join(', '), radius: x.kind === 'city' ? 25 : null,
  ...(x.kind !== 'city' && { kind: x.kind }), ...(x.countryCode && { country: x.countryCode }), ...(x.regionKey && x.kind !== 'region' && { region: x.regionKey }), ...(x.cityKey && { city: x.cityKey }),
});
/** Cities, states, countries and pincodes on Meta. A city also has a distance around it. */
export function CityPicker({ accountId, cities, onChange }: { accountId: string | null; cities: EditCity[]; onChange: (cities: EditCity[]) => void }) {
  const inside = insideOf(cities);
  return <>
    {accountId && cities.length < MOST && <Finder<PublishCityDto> label="Search for a city, state, country or pincode" placeholder="City, state, country or pincode" url={`/publish/cities?account=${accountId}`} read={(d) => d.cities}
      show={(x) => `${[x.name, x.city, x.region, x.country].filter(Boolean).join(', ')} · ${WORD[x.kind]}`}
      many={{ accountId, room: MOST - cities.length, onFound: (d: { cities: PublishCityDto[] }) => onChange([...cities, ...d.cities.map(picked).filter((x) => !cities.some((y) => same(y, x)))]) }}
      onPick={(x) => { const next = picked(x); if (!cities.some((y) => same(y, next))) onChange([...cities, next]); }} />}
    {accountId && cities.length < MOST && <small className="muted">{PASTE}</small>}
    {!accountId && !cities.length && <small className="muted">{FIRST}</small>}
    {cities.length > 0 && <ul className="city-list">{cities.map((x) => (
      <li key={`${x.kind}:${x.key}`}><b>{x.name}</b>
        {x.kind ? <span className="muted">{WHOLE[x.kind]}</span> : <select className="form-select w-auto" aria-label={`Distance around ${x.name}`} value={x.radius ?? ''} onChange={(e) => onChange(cities.map((y) => (same(y, x) ? { ...y, radius: e.target.value ? Number(e.target.value) : null } : y)))}>
          <option value="">The city only</option>
          {[...new Set([...RADII, ...(x.radius ? [x.radius] : [])])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>+ {r} km</option>)}
        </select>}
        <button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => onChange(cities.filter((y) => !same(y, x)))}><X size={16} /></button>
      </li>))}</ul>}
    {inside && <p className="text-danger small mb-0" role="alert">{insideText(inside)}</p>}
    <AreaMap places={cities} />
  </>;
}
