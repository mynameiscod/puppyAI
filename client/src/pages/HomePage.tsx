import { COMPANY } from '@puppy/shared';
import { ArrowRight, Check, CirclePause, Lightbulb, Play, TrendingUp, TriangleAlert } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { DashboardPreview } from '../components/AuthShowcase';
import { BrandLockup, Logo } from '../components/Logo';

/** Set to true when ad creation, with pause and restart, is opened to customers, to take the "Opening soon" labels off. */
const AD_CREATION_OPEN = false;
const Soon = () => (AD_CREATION_OPEN ? null : <span className="home-soon">Opening soon</span>);

const NETWORKS = [
  { id: 'meta', name: 'Meta Ads', note: 'Facebook and Instagram' },
  { id: 'google', name: 'Google Ads', note: 'Search, YouTube and more' },
  { id: 'openai', name: 'ChatGPT Ads', note: 'Ads inside ChatGPT' },
];

// Every business, ad and number below is made up.
const LIBRARY = [
  { look: 'a', brand: 'Northside Academy', poster: 'Learn Python after work', days: 94, video: false, winner: true },
  { look: 'b', brand: 'Brightpath Classes', poster: 'A day in our design lab', days: 61, video: true, winner: true },
  { look: 'c', brand: 'Skillyard', poster: 'Weekend batch. 30 seats.', days: 38, video: false, winner: true },
  { look: 'd', brand: 'Codehouse', poster: 'Free demo this Saturday', days: 6, video: false, winner: false },
];

const CAMPAIGNS = [
  { net: 'meta', name: 'Python weekend batch', spend: '₹12,400', leads: 164, cost: '₹76', tone: 'good', say: 'Give more budget' },
  { net: 'google', name: 'Data course, search', spend: '₹9,800', leads: 92, cost: '₹107', tone: 'ok', say: 'Keep as it is' },
  { net: 'meta', name: 'Design course video', spend: '₹7,100', leads: 31, cost: '₹229', tone: 'bad', say: 'Cut back' },
];

const Example = () => <span className="hm-mock-tag">Example</span>;

function Library() {
  return (
    <div className="hm-mock" role="img" aria-label="Example of the ads library: four competitor ads, with how many days each has been running">
      <div className="hm-mock-head" aria-hidden><b>Competitor ads</b><Example /></div>
      <div className="hm-lib" aria-hidden>
        {LIBRARY.map((a) => (
          <div key={a.brand} className="hm-lib-ad">
            <div className={`hm-poster hm-poster-${a.look}`}><b>{a.poster}</b>{a.video && <i><Play size={16} /></i>}</div>
            <p><b>{a.brand}</b>Running {a.days} days</p>
            {a.winner && <span className="hm-lib-win">Winner</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function Idea() {
  return (
    <div className="hm-mock" role="img" aria-label="Example of an ad idea, with the reason it should work and buttons to approve or reject it">
      <div className="hm-mock-head" aria-hidden><b>Ad idea</b><Example /></div>
      <div aria-hidden>
        <p className="hm-idea-name"><Lightbulb size={17} />After-work learners</p>
        <p className="hm-idea-text">Finish work at 6. Start Python at 7. Live evening classes in Hyderabad, with a trainer who answers your questions.</p>
        <p className="hm-idea-why"><b>Why it should work</b>Ads that speak to working people have run the longest among your competitors.</p>
        <div className="hm-mock-actions"><span className="hm-mock-btn main">Approve</span><span className="hm-mock-btn">Reject</span></div>
      </div>
    </div>
  );
}

function Publish() {
  return (
    <div className="hm-mock hm-pub" role="img" aria-label="Example of creating an ad: a preview of the ad beside its budget, audience and one Approve and create button">
      <div className="hm-pub-ad" aria-hidden>
        <p><b>Your institute</b>Sponsored</p>
        <div className="hm-poster hm-poster-a"><b>Start Python at 7 pm</b></div>
        <div className="hm-pub-cta"><span>Evening batch, Hyderabad</span><span className="hm-mock-btn">Sign up</span></div>
      </div>
      <div className="hm-pub-form" aria-hidden>
        <div className="hm-mock-head"><b>New ad</b><Example /></div>
        <dl>
          <div><dt>Where</dt><dd><Logo id="meta" name="Meta" size={20} />Facebook and Instagram</dd></div>
          <div><dt>Budget</dt><dd>₹500 a day</dd></div>
          <div><dt>Audience</dt><dd>Hyderabad, ages 21 to 35</dd></div>
        </dl>
        <span className="hm-mock-btn main wide">Approve and create</span>
        <p className="hm-pub-paused"><CirclePause size={16} />Created paused. You choose when it starts.</p>
      </div>
    </div>
  );
}

function Performance() {
  return (
    <div className="hm-mock" role="img" aria-label="Example of the performance page: three campaigns with spend, leads and cost per lead, and what to do with each">
      <div className="hm-mock-head" aria-hidden><b>Campaigns, last 30 days</b><Example /></div>
      <ul className="hm-perf" aria-hidden>
        <li className="hm-perf-top"><span>Campaign</span><span>Spend</span><span>Leads</span><span>Per lead</span><span>What to do</span></li>
        {CAMPAIGNS.map((c) => (
          <li key={c.name}>
            <span className="hm-perf-name"><Logo id={c.net} name={c.net} size={22} />{c.name}</span>
            <span data-label="Spend">{c.spend}</span><span data-label="Leads">{c.leads}</span><span data-label="Per lead">{c.cost}</span>
            <span><em className={`hm-say hm-say-${c.tone}`}>{c.tone === 'good' ? <TrendingUp size={14} /> : c.tone === 'bad' ? <TriangleAlert size={14} /> : <Check size={14} />}{c.say}</em></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The public front page. Google's app review needs one that explains Puppy and its use of Google data without signing in. */
export function HomePage() {
  const { hash } = useLocation();
  useEffect(() => { if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [hash]);
  return (
    <div className="home">
      <a className="skip" href="#main">Skip to content</a>
      <header className="home-top">
        <Link to="/"><BrandLockup tone="light" /></Link>
        <nav className="home-jump" aria-label="On this page">
          <a href="#library">Ads library</a><a href="#ideas">Ad ideas</a><a href="#create">Create ads</a><a href="#performance">Performance</a>
        </nav>
        <nav className="home-account" aria-label="Account">
          <Link className="home-signin" to="/signin">Sign in</Link>
          <Link className="btn btn-primary" to="/signup">Create account</Link>
        </nav>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="home-hero">
          <div>
            <h1>All your ads, from idea to results, in one place.</h1>
            <p>Connect every ad account to a single app. See which competitor ads last, get new ad ideas{AD_CREATION_OPEN && ', create your ads'}, and check what every rupee brings back.</p>
            <Link className="btn btn-primary btn-lg" to="/signup">Create account<ArrowRight size={18} aria-hidden /></Link>
          </div>
          <DashboardPreview />
        </section>

        <section className="home-connect" aria-labelledby="connect">
          <div>
            <h2 id="connect">Connect all your ad accounts</h2>
            <p>Bring in as many accounts as you run, from three networks. Their campaigns, ads and numbers appear together.</p>
          </div>
          <ul>{NETWORKS.map((n) => <li key={n.id}><Logo id={n.id} name={n.name} size={44} /><span><b>{n.name}</b>{n.note}</span></li>)}</ul>
        </section>

        <section className="home-row" id="library" aria-labelledby="library-title">
          <div>
            <h2 id="library-title">An ads library of what your competitors run</h2>
            <p>Choose the competitors or topics to follow. Puppy collects their Facebook, Instagram and Google ads every night, and keeps a copy even after an ad stops.</p>
            <p>Ads that run for 30 days or more are marked as winners, because businesses rarely keep paying for ads that don’t work.</p>
          </div>
          <Library />
        </section>

        <section className="home-row flip" id="ideas" aria-labelledby="ideas-title">
          <div>
            <h2 id="ideas-title">Ad ideas based on what already works</h2>
            <p>Tell Puppy what you’re promoting. AI studies the winning competitor ads and your own best Facebook and Instagram ads, then writes new ones for you.</p>
            <p>Each idea comes with the text, a plan for the picture or video, and the reason it should work. Get them in English, Telugu, Hindi or a mix.</p>
          </div>
          <Idea />
        </section>

        <section className="home-create" id="create" aria-labelledby="create-title">
          <div>
            <h2 id="create-title">Create, manage and pause your ads from one app</h2>
            <p>Add your text, picture or video, budget and audience, and see how the ad will look. Click once to approve, and Puppy builds the whole ad in your ad account. It starts paused, so nothing is spent until you turn it on.</p>
            <ul className="home-stages">
              <li><b>Create and publish on Facebook and Instagram</b><Soon /></li>
              <li><b>Edit, pause and restart on Facebook and Instagram</b><Soon /></li>
              <li><b>Create, edit, pause and restart on ChatGPT Ads</b><Soon /></li>
              <li><b>Creating ads on Google</b><span className="home-planned">Planned</span></li>
            </ul>
          </div>
          <Publish />
        </section>

        <section className="home-perf" id="performance" aria-labelledby="performance-title">
          <div>
            <h2 id="performance-title">See how every ad performs, and what to do next</h2>
            <p>Puppy checks your campaigns every hour. It shows which ads bring leads at a good price, which ones waste money, and what needs your attention today.</p>
          </div>
          <Performance />
          <div className="home-crm">
            <div><h3>Find where leads are lost</h3><p>Connect your CRM to follow each lead from the ad to the sale, and see which campaigns bring paying customers.</p></div>
            <div><h3>Learn from your sales calls</h3><p>If your CRM records calls, AI reviews them and shows common objections, call outcomes and tips for your team.</p></div>
          </div>
        </section>

        <section className="home-data" aria-labelledby="your-data">
          <div>
            <h2 id="your-data">Your ad accounts stay yours</h2>
            <p>You choose which accounts to connect. Puppy uses their data to show you how your ads are doing and what to do next.</p>
            <p>Read the <Link to="/privacy">privacy policy</Link> for the full details.</p>
          </div>
          <dl>
            <div><dt><Logo id="meta" name="Meta" size={28} />Meta</dt><dd>Puppy reads your ad accounts, campaigns, ads and daily results. Creating, editing, pausing and restarting ads needs a separate permission, which you give only if you want it.</dd></div>
            <div><dt><Logo id="google" name="Google" size={28} />Google</dt><dd>Puppy reads the email of the login you connect, your Google Ads account names, campaigns, ads and daily results. Google has one permission for viewing and managing ads. Today Puppy uses it only to read, and changes nothing in Google Ads.</dd></div>
            <div><dt><Logo id="openai" name="ChatGPT" size={28} />ChatGPT</dt><dd>You connect with an API key from your ads account. Puppy reads your campaigns, ads and daily results. Creating, editing, pausing and restarting them is something you turn on yourself.</dd></div>
          </dl>
          <ul>
            <li><b>Nothing changes without you.</b> Puppy creates, edits, pauses or restarts an ad only when you say so.</li>
            <li><b>Never sold.</b> Puppy does not sell your data or use it to advertise to you.</li>
            <li><b>Leave at any time.</b> Disconnect a login, and Puppy deletes its access key, ad accounts and daily numbers.</li>
          </ul>
        </section>

        <section className="home-end">
          <h2>Bring your ads together today</h2>
          <Link className="btn btn-primary btn-lg" to="/signup">Create account<ArrowRight size={18} aria-hidden /></Link>
        </section>
      </main>

      <footer className="home-foot">
        <p><b>Puppy Ads AI</b> is run by {COMPANY.legalName}<br />{COMPANY.address}<br /><a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a></p>
        <nav aria-label="Legal"><Link to="/privacy">Privacy policy</Link><Link to="/terms">Terms of service</Link></nav>
      </footer>
    </div>
  );
}
