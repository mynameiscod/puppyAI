import type { EditCity, MapAreaDto } from '@puppy/shared';
import { useEffect, useState } from 'react';
import { http } from '../lib/api';

const W = 640, H = 360, TILE = 256, MOST = 25;
/** Below this the street map shows whole countries, and its country borders are not the ones every country accepts. Then only the outlines are drawn. */
const STREETS_FROM = 6;
/** The same goes for the outlines of these states, and of India itself. */
const drawable = (p: EditCity) => p.kind !== 'country' && !(p.kind === 'region' && /^(jammu|ladakh)/i.test(p.name));
const known = new Map<string, Promise<MapAreaDto | null>>();
const short = (name: string) => name.split(',')[0]!;
const idOf = (c: EditCity) => `${c.kind ?? 'city'}:${c.key}`;
function load(c: EditCity): Promise<MapAreaDto | null> {
  const id = idOf(c), had = known.get(id);
  if (had) return had;
  const asked = http.get<{ area: MapAreaDto | null }>('/publish/area', { params: { kind: c.kind ?? 'city', name: c.kind === 'zip' ? short(c.name) : c.name, country: c.country } }).then((r) => r.data.area);
  known.set(id, asked);
  asked.catch(() => known.delete(id));
  return asked;
}

/** The whole world as a square from 0 to 1, the way map pictures are cut. */
const flat = (lat: number, lon: number): [number, number] => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [lon / 360 + 0.5, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
const EARTH_KM = 40_075;
const list = (names: string[]) => new Intl.ListFormat('en').format(names);

/** A picture of the chosen places: each city's circle or its boundary, each state's boundary, and a dot for a pincode. */
export function AreaMap({ places }: { places: EditCity[] }) {
  const drawn = places.filter(drawable).slice(0, MOST), whole = places.filter((p) => !drawable(p));
  const [areas, setAreas] = useState<Record<string, MapAreaDto | null>>({});
  const [failed, setFailed] = useState(false);
  const wanted = drawn.map(idOf).join();
  useEffect(() => {
    let live = true;
    setFailed(false);
    // One after another: the map service answers one a second, and the browser must stay free for other requests.
    void (async () => {
      for (const p of drawn) {
        if (!live) return;
        try { const a = await load(p); if (live) setAreas((x) => ({ ...x, [idOf(p)]: a })); } catch { if (live) setFailed(true); return; }
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  if (!places.length) return null;

  const found = drawn.flatMap((p) => { const a = areas[idOf(p)]; return a ? [{ p, a, id: idOf(p) }] : []; });
  const waiting = !failed && drawn.some((p) => areas[idOf(p)] === undefined);
  const points = found.flatMap(({ p, a }) => {
    const [x, y] = flat(a.lat, a.lon), r = (p.radius ?? (a.rings.length ? 0 : p.kind === 'zip' ? 3 : 8)) / (EARTH_KM * Math.cos((a.lat * Math.PI) / 180));
    return [[x - r, y - r], [x + r, y + r], ...a.rings.flat().map(([lat, lon]) => flat(lat, lon))];
  });
  let picture = null;
  if (points.length) {
    let [x0, y0, x1, y1] = [1, 1, 0, 0];
    for (const [x, y] of points) { x0 = Math.min(x0, x!); y0 = Math.min(y0, y!); x1 = Math.max(x1, x!); y1 = Math.max(y1, y!); }
    const zoom = Math.max(0, Math.min(12, Math.floor(Math.log2(Math.min((W * 0.92) / (x1 - x0), (H * 0.92) / (y1 - y0)) / TILE))));
    const size = TILE * 2 ** zoom, left = ((x0 + x1) / 2) * size - W / 2, top = ((y0 + y1) / 2) * size - H / 2;
    const put = (lat: number, lon: number) => { const [x, y] = flat(lat, lon); return [x * size - left, y * size - top] as const; };
    const tiles: [number, number][] = [];
    if (zoom >= STREETS_FROM) for (let x = Math.floor(left / TILE); x * TILE < left + W; x++) for (let y = Math.floor(top / TILE); y * TILE < top + H; y++) if (x >= 0 && y >= 0 && x < 2 ** zoom && y < 2 ** zoom) tiles.push([x, y]);
    picture = <div className="area-map" role="img" aria-label={`Map of ${list(found.map(({ p }) => (p.radius ? `${p.name} and ${p.radius} km around it` : p.name)))}`}>
      {tiles.map(([x, y]) => <img key={`${zoom}/${x}/${y}`} src={`https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`} alt="" referrerPolicy="strict-origin-when-cross-origin" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }}
        style={{ left: `${((x * TILE - left) / W) * 100}%`, top: `${((y * TILE - top) / H) * 100}%`, width: `${(TILE / W) * 100}%`, height: `${(TILE / H) * 100}%` }} />)}
      <svg viewBox={`0 0 ${W} ${H}`} aria-hidden>
        {found.map(({ p, a, id }) => {
          const [x, y] = put(a.lat, a.lon), r = p.radius ? (p.radius / (EARTH_KM * Math.cos((a.lat * Math.PI) / 180))) * size : 0;
          return <g key={id}>
            {a.rings.length > 0 && <path className={r ? 'edge' : 'area'} d={a.rings.map((ring) => `M${ring.map(([lat, lon]) => put(lat, lon).map((v) => v.toFixed(1)).join(' ')).join('L')}Z`).join('')} />}
            {r > 0 && <circle className="area" cx={x} cy={y} r={r} />}
            {(r > 0 || !a.rings.length) && <circle className="spot" cx={x} cy={y} r={4} />}
            {found.length <= 8 && <text x={x} y={y - 9}>{short(p.name)}</text>}
          </g>;
        })}
      </svg>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
    </div>;
  }
  const bare = found.filter(({ p, a }) => !a.rings.length && !p.radius && !p.kind).map(({ p }) => short(p.name)), missing = drawn.filter((p) => areas[idOf(p)] === null).map((p) => short(p.name));
  const notes = [
    bare.length && `No boundary is available for ${list(bare)}, so a dot marks the centre. Choose a distance to see the circle.`,
    found.some(({ p, a }) => p.kind === 'zip' && !a.rings.length) && 'A dot marks the centre of a pincode. The ad shows in its whole area, but no boundary is available for it.',
    missing.length && `${list(missing)} could not be found on the map. The ad can still show there.`,
    whole.length && `${list(whole.map((c) => c.name))}: the ad can show in the whole area. It is not drawn on the map.`,
    places.length - whole.length > MOST && `The map shows the first ${MOST} places.`,
    failed && 'The map is not available right now. Your places are still set.',
    picture && 'The map is a guide. Meta’s own lines can be a little different.',
  ].filter(Boolean);
  return <div className="area-box">
    {picture}
    {waiting && <small className="muted" role="status"><span className="spinner-border spinner-border-sm" aria-hidden /> Drawing the map…</small>}
    {notes.map((n) => <small key={String(n)} className="muted">{n}</small>)}
  </div>;
}
