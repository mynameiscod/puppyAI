import { Logo } from './Logo';

/** Fixed demonstration numbers: the sign-in page never loads real ad data. */
const DAYS = [['Mon', 48], ['Tue', 61], ['Wed', 57], ['Thu', 75], ['Fri', 80], ['Sat', 71], ['Sun', 94]] as const;
const PLATFORMS = [
  { id: 'meta', name: 'Meta Ads', spend: '₹29.4K', share: 61 },
  { id: 'google', name: 'Google Ads', spend: '₹18.9K', share: 39 },
];

/** Lines stretch to the card's width; labels are HTML so they stay 11px at every size. */
function LeadsChart() {
  const n = DAYS.length - 1, max = 100;
  const pts = DAYS.map(([, v], i) => [(i / n) * 100, (1 - v / max) * 100] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x},${y}`).join(' ');
  const [lx, ly] = pts[n];
  return (
    <div className="preview-chart" role="img" aria-label="Daily leads for seven days, rising from 48 on Monday to 94 on Sunday. Illustrative data.">
      <div className="chart-y" aria-hidden><span>100</span><span>50</span><span>0</span></div>
      <div className="chart-plot" aria-hidden>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none">
          {[0, 50, 100].map((y) => <line key={y} x1="0" x2="100" y1={y} y2={y} stroke="#DCE5DE" vectorEffect="non-scaling-stroke" />)}
          <path d={`${line} L100,100 L0,100 Z`} fill="rgba(16,61,50,0.08)" />
          <path d={line} fill="none" stroke="#103D32" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <i className="chart-dot" style={{ left: `${lx}%`, top: `${ly}%` }} />
      </div>
      <div className="chart-x" aria-hidden>{DAYS.map(([d]) => <span key={d}>{d}</span>)}</div>
    </div>
  );
}

export function DashboardPreview() {
  return (
    <figure className="preview" aria-label="Example of the Puppy dashboard with illustrative data">
      <figcaption className="preview-head"><b>Performance overview</b><span>Illustrative data</span></figcaption>
      <dl className="preview-kpis">
        <div><dt>Ad spend</dt><dd>₹48,250</dd></div>
        <div><dt>Leads</dt><dd>486</dd></div>
        <div><dt>Cost per lead</dt><dd>₹99</dd></div>
      </dl>
      <p className="preview-label">Daily leads, last 7 days</p>
      <LeadsChart />
      <ul className="preview-split">
        {PLATFORMS.map((p) => (
          <li key={p.id}>
            <span className="preview-name"><Logo id={p.id} name={p.name} size={20} />{p.name}</span>
            <span className="preview-bar" aria-hidden><i style={{ width: `${p.share}%` }} /></span>
            <span className="preview-val">{p.spend} <small>{p.share}%</small></span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function PlatformIntegrations() {
  return (
    <div className="integrations">
      <h3>Available integrations</h3>
      <ul>{PLATFORMS.map((p) => <li key={p.id}><Logo id={p.id} name={p.name} size={28} />{p.name}</li>)}</ul>
      <p>More advertising platforms planned.</p>
    </div>
  );
}

export function ProductShowcase() {
  return (
    <section className="showcase" aria-labelledby="showcase-title">
      <div>
        <h2 id="showcase-title">Every ad account.<br />One <em>intelligent</em><br />workspace.</h2>
        <p>See what you spend, compare campaign results, and discover where your advertising budget works best.</p>
      </div>
      <DashboardPreview />
      <PlatformIntegrations />
    </section>
  );
}
