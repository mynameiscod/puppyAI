import { CHATGPT_LIMITS, insideOf, insideText, type EditCity, type PublishCityDto, type PublishPlaceDto } from '@puppy/shared';
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, http } from '../lib/api';
import { AreaMap } from './AreaMap';

/** Looks things up at the ad platform while the owner types. A slow old answer never replaces a newer one. */
export function Finder<T>({ label, placeholder, url, read, show, onPick }: { label: string; placeholder: string; url: string; read: (data: any) => T[]; show: (item: T) => string; onPick: (item: T) => void }) {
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

/** Where a ChatGPT ad shows. Without an account the places can be seen but not searched. */
export function PlacePicker({ accountId, places, onChange }: { accountId: string | null; places: PublishPlaceDto[]; onChange: (places: PublishPlaceDto[]) => void }) {
  return <>
    {accountId && places.length < CHATGPT_LIMITS.places && <Finder<PublishPlaceDto> label="Search for a place" placeholder="Search for a state, city or country, such as Telangana" url={`/publish/places?account=${accountId}`} read={(d) => d.places} show={(x) => x.name}
      onPick={(x) => { if (!places.some((y) => y.id === x.id)) onChange([...places, x]); }} />}
    {places.length > 0 && <ul className="city-list">{places.map((x) => (
      <li key={x.id}><b>{x.name}</b><button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => onChange(places.filter((y) => y.id !== x.id))}><X size={16} /></button></li>))}</ul>}
  </>;
}

const RADII = [17, 25, 40, 60, 80];
const WORD = { city: 'City', region: 'State', country: 'Country' } as const;
const same = (a: EditCity, b: EditCity) => a.key === b.key && a.kind === b.kind;
const picked = (x: PublishCityDto): EditCity => ({
  key: x.key, name: [x.name, x.kind === 'city' ? x.region : x.country].filter(Boolean).join(', '), radius: x.kind === 'city' ? 25 : null,
  ...(x.kind !== 'city' && { kind: x.kind }), ...(x.countryCode && { country: x.countryCode }), ...(x.kind === 'city' && x.regionKey && { region: x.regionKey }),
});
/** Cities, states and countries on Meta. A city also has a distance around it. */
export function CityPicker({ accountId, cities, onChange }: { accountId: string | null; cities: EditCity[]; onChange: (cities: EditCity[]) => void }) {
  const inside = insideOf(cities);
  return <>
    {accountId && <Finder<PublishCityDto> label="Search for a city, state or country" placeholder="Search for a city, state or country" url={`/publish/cities?account=${accountId}`} read={(d) => d.cities}
      show={(x) => `${[x.name, x.region, x.country].filter(Boolean).join(', ')} · ${WORD[x.kind]}`}
      onPick={(x) => { const next = picked(x); if (!cities.some((y) => same(y, next))) onChange([...cities, next]); }} />}
    {cities.length > 0 && <ul className="city-list">{cities.map((x) => (
      <li key={`${x.kind}:${x.key}`}><b>{x.name}</b>
        {x.kind ? <span className="muted">Whole {x.kind === 'region' ? 'state' : 'country'}</span> : <select className="form-select w-auto" aria-label={`Distance around ${x.name}`} value={x.radius ?? ''} onChange={(e) => onChange(cities.map((y) => (same(y, x) ? { ...y, radius: e.target.value ? Number(e.target.value) : null } : y)))}>
          <option value="">The city only</option>
          {[...new Set([...RADII, ...(x.radius ? [x.radius] : [])])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>+ {r} km</option>)}
        </select>}
        <button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => onChange(cities.filter((y) => !same(y, x)))}><X size={16} /></button>
      </li>))}</ul>}
    {inside && <p className="text-danger small mb-0" role="alert">{insideText(inside)}</p>}
    <AreaMap places={cities} />
  </>;
}
