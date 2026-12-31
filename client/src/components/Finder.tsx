import { CHATGPT_LIMITS, type EditCity, type PublishCityDto, type PublishPlaceDto } from '@puppy/shared';
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorText, http } from '../lib/api';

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
/** Cities on Meta, each with a distance around it. */
export function CityPicker({ accountId, cities, onChange }: { accountId: string | null; cities: EditCity[]; onChange: (cities: EditCity[]) => void }) {
  return <>
    {accountId && <Finder<PublishCityDto> label="Search for a city" placeholder="Search for a city, such as Hyderabad" url={`/publish/cities?account=${accountId}`} read={(d) => d.cities}
      show={(x) => [x.name, x.region, x.country].filter(Boolean).join(', ')}
      onPick={(x) => { if (!cities.some((y) => y.key === x.key)) onChange([...cities, { key: x.key, name: [x.name, x.region].filter(Boolean).join(', '), radius: 25 }]); }} />}
    {cities.length > 0 && <ul className="city-list">{cities.map((x) => (
      <li key={x.key}><b>{x.name}</b>
        <select className="form-select w-auto" aria-label={`Distance around ${x.name}`} value={x.radius ?? ''} onChange={(e) => onChange(cities.map((y) => (y.key === x.key ? { ...y, radius: e.target.value ? Number(e.target.value) : null } : y)))}>
          <option value="">The city only</option>
          {[...new Set([...RADII, ...(x.radius ? [x.radius] : [])])].sort((a, b) => a - b).map((r) => <option key={r} value={r}>+ {r} km</option>)}
        </select>
        <button type="button" className="icon-btn" aria-label={`Remove ${x.name}`} onClick={() => onChange(cities.filter((y) => y.key !== x.key))}><X size={16} /></button>
      </li>))}</ul>}
  </>;
}
