import { COMPANY } from '@puppy/shared';
import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BrandLockup } from '../components/Logo';

const company = COMPANY.legalName || '[business name]';
const Email = () => (COMPANY.email ? <a href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a> : <>[contact email]</>);

function Legal({ title, children }: { title: string; children: ReactNode }) {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView(); else window.scrollTo(0, 0);
  }, [hash, title]);
  return (
    <div className="legal">
      <header><Link className="brand" to="/"><BrandLockup tone="light" /></Link><nav><Link to="/privacy">Privacy</Link><Link to="/terms">Terms</Link></nav></header>
      <main>
        {!COMPANY.effectiveDate && <div className="alert alert-warning"><b>Draft.</b> This page is not in force yet. It is waiting for a legal review.</div>}
        <h1>{title}</h1>
        <p className="muted">In force from {COMPANY.effectiveDate || '[date]'}</p>
        {children}
      </main>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <Legal title="Privacy policy">
      <p>Puppy Ads AI (“Puppy”) is run by {company}, {COMPANY.address || '[address]'}. It shows a business its advertising accounts in one place. This page says what information Puppy holds and what happens to it.</p>

      <h2>What we hold</h2>
      <ul>
        <li><b>Your account:</b> your name, email, business name and password. The password is stored in scrambled form that we cannot read back.</li>
        <li><b>Your Meta and Google connection:</b> the name or email of the login you connect, and an access key. The key is encrypted. We never receive your Meta or Google password.</li>
        <li><b>Your advertising numbers:</b> account and campaign names, and daily spend, views, clicks and results.</li>
        <li><b>Ads you prepare in Puppy:</b> the text, picture or video, budget, dates and audience you choose, who approved the ad, and Meta’s answer. Disconnecting a login does not delete these. You can delete a draft yourself, or ask us to delete the rest.</li>
        <li><b>Activity:</b> which accounts were connected or removed, when, and by whom.</li>
        <li><b>Technical records:</b> your internet address and the pages requested, used to keep the service secure and working.</li>
      </ul>
      <p>Puppy does not collect the names, phone numbers or messages of people who respond to your ads.</p>

      <h2>How we use it</h2>
      <p>We use this information to show you your dashboard, point out problems in your accounts, keep Puppy secure, and send you emails about your account. Puppy only reads from Meta and Google, unless you turn on ad creation for a Meta login. Turning it on is a separate sign-in at Meta, which gives Puppy permission to create and change ads in that login’s ad accounts and to see its Facebook Pages and lead forms.</p>
      <p>With ad creation on, Puppy creates an ad in your business’s own ad account only when the workspace owner approves it. When you add a picture or video to a draft, Puppy sends that file to your ad account’s media library at Meta, so you can see a preview before approving. Every ad is created paused, and spends nothing until someone turns it on at Meta.</p>
      <p>We do not sell your information or use it to advertise to you.</p>

      <h2>Information from Google</h2>
      <p>Puppy’s use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>

      <h2>Who else handles it</h2>
      <p>The companies that host Puppy and deliver its emails handle information on our behalf. We may also share information when the law requires it. Other businesses using Puppy cannot see yours.</p>

      <h2>Cookies</h2>
      <p>Puppy uses one cookie, which keeps you signed in. Your browser also remembers whether you chose the light or dark theme. There are no advertising or tracking cookies.</p>

      <h2>How long we keep it</h2>
      <p>We keep your information while your account is open. When you disconnect a Meta or Google login, its access key, ad accounts and numbers are deleted straight away. Your activity list keeps a note that it was connected. Backup copies are deleted after about 14 days.</p>

      <h2 id="delete">How to delete your information</h2>
      <ol>
        <li><b>To remove a Meta or Google login and all its ad accounts:</b> sign in, open Ad networks, and choose Disconnect.</li>
        <li><b>To delete everything:</b> write to <Email /> from the email you use for Puppy. We will delete your account and its information within 30 days.</li>
        <li><b>To end Puppy’s access from the other side:</b> remove Puppy under connected apps in your Facebook or Google account settings.</li>
      </ol>

      <h2>Your rights</h2>
      <p>You can ask for a copy of your information, ask us to correct or delete it, withdraw your consent, or make a complaint. Write to <Email />. If our answer does not settle it, you can take the matter to the authority responsible for data protection where you live.</p>

      <h2>Changes</h2>
      <p>If we change this policy in a way that matters to you, we will email you before it takes effect.</p>
    </Legal>
  );
}

export function TermsPage() {
  return (
    <Legal title="Terms of service">
      <p>These terms are an agreement between you and {company}, {COMPANY.address || '[address]'}, about using Puppy Ads AI (“Puppy”). By creating an account, you accept them.</p>

      <h2>Your account</h2>
      <p>You must be at least 18 and allowed to act for the business you sign up. Keep your password private, and tell us if you think someone else has used your account.</p>

      <h2>Accounts you connect</h2>
      <p>Connect only advertising accounts that you own or have permission to view, and create ads only in accounts and for Pages you are allowed to advertise with. Your agreements with Meta, Google and other networks still apply. Puppy is not run or endorsed by them.</p>

      <h2>What Puppy does</h2>
      <p>Puppy shows figures supplied by advertising networks and points out things worth checking. Networks correct their figures later, and updates can be delayed, so compare with the network itself before making an important decision. Puppy’s suggestions are not a promise of results, or financial advice.</p>

      <h2>Ads you create with Puppy</h2>
      <p>If you turn on ad creation, Puppy creates ads in your business’s own Meta ad account when the workspace owner approves them. They are created paused. You decide whether to turn them on, and Meta charges you directly for what they spend. You are responsible for what your ads say and show, for having the right to use the pictures and videos in them, and for following Meta’s advertising rules and the law. Meta may reject an ad. Puppy’s budget limits are checked when an ad is approved. They do not stop spending at Meta, so watch your budgets there too.</p>

      <h2>Fair use</h2>
      <p>Do not try to break into Puppy, overload it, copy it to build a competing service, or use it for anything unlawful. We may suspend an account that does.</p>

      <h2>Your information</h2>
      <p>Your information stays yours. You allow us to handle it so that we can provide Puppy, as our <Link to="/privacy">privacy policy</Link> describes.</p>

      <h2>Availability and ending</h2>
      <p>We work to keep Puppy running, but it may sometimes be unavailable, or lose access to a network for reasons outside our control. You can stop using Puppy and ask us to delete your account at any time. If we close the service, we will give you reasonable notice.</p>

      <h2>Responsibility</h2>
      <p>As far as the law allows, we are not responsible for lost profit or for decisions made using Puppy’s figures. Nothing here removes rights that the law does not let you give up.</p>

      <h2>Law and contact</h2>
      <p>Indian law applies, and the courts of {COMPANY.city || '[city]'} will handle disputes. Write to <Email /> with any question.</p>
    </Legal>
  );
}
