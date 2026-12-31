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
        <div className="legal-side">
          <h1>{title}</h1>
          <p className="muted">In force from {COMPANY.effectiveDate || '[date]'}</p>
          {!COMPANY.effectiveDate && <div className="alert alert-warning"><b>Draft.</b> This page is not in force yet. It is waiting for a legal review.</div>}
        </div>
        <div className="legal-text">{children}</div>
      </main>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <Legal title="Privacy policy">
      <p>Puppy Ads AI (“Puppy”) is run by {company}, {COMPANY.address || '[address]'}. It helps a business see how its ads are doing, learn from competitor ads and follow its leads. This page says what information Puppy holds, who else receives it, and how to have it deleted.</p>

      <h2>What we hold</h2>
      <ul>
        <li><b>Your account:</b> your name, email, business name and password. The password is stored in scrambled form that we cannot read back.</li>
        <li><b>Your ad connections:</b> for Meta and Google, the name or email of the login you connect, and an access key. For ChatGPT Ads, the API key you give us. Keys are encrypted. We never receive your Meta, Google or OpenAI password.</li>
        <li><b>Your ads and their numbers:</b> account, campaign and ad names, the text and picture of your ads, and daily spend, views, clicks and results.</li>
        <li><b>Leads from your CRM, if you connect it:</b> see <a href="#leads">Leads and sales calls</a>.</li>
        <li><b>Competitor ads:</b> the competitors and search words you follow, and copies of the public ads found for them.</li>
        <li><b>What you write and save:</b> what you ask for in ad ideas, the ideas themselves, your plans, budgets and notes.</li>
        <li><b>Ads you prepare in Puppy, if ad creation is open to you:</b> the text, picture or video, budget, dates and audience you choose, who approved the ad, and the answer from Meta or OpenAI.</li>
        <li><b>Alerts and activity:</b> problems Puppy found in your campaigns, and what was connected, changed or removed, when, and by whom.</li>
        <li><b>Technical records:</b> your internet address and the pages requested, used to keep the service secure and working.</li>
      </ul>

      <h2>How we use it</h2>
      <p>We use this information to show you your ads and results, point out problems, write the ad ideas and call reviews you ask for, keep Puppy secure, and send you emails about your account and your ads.</p>
      <p>Puppy only reads from your ad accounts, unless ad creation is open to you and you turn it on for a Meta login or a ChatGPT Ads key, or you turn on pause and restart for ChatGPT Ads. Ad creation is a separate sign-in at Meta. It lets Puppy create and change ads in that login’s ad accounts, and see its Facebook Pages and lead forms. For ChatGPT Ads it is a switch, and it lets Puppy create and change ads in that ad account with the API key you gave us. Puppy then creates an ad only when the workspace owner approves it. When you add a picture or video, Puppy sends it to your ad account at Meta or OpenAI before you approve the ad, for the preview and to check that it can be used. Every ad is created paused, and spends nothing until someone turns it on.</p>
      <p>With the same permission, the workspace owner can edit, pause and restart campaigns, ad sets and ads in that Meta login’s ad accounts, including ones made outside Puppy. If the owner turns it on for ChatGPT Ads, they can pause and restart in that ad account too, with the API key they gave us. If the owner turns on creating and editing for ChatGPT Ads, they can also edit its campaigns, ad groups and ads there. Puppy does this only when the owner asks for it, and notes it in the activity list.</p>
      <p>We do not sell your information or use it to advertise to you.</p>

      <h2 id="leads">Leads and sales calls</h2>
      <p>This applies only if a business connects its CRM to Puppy. The business decides which leads and calls Puppy reads, and Puppy handles them on its behalf.</p>
      <ul>
        <li><b>Leads:</b> Puppy keeps the lead’s number in the CRM, its dates, campaign, source and stage, the amount paid, the reason it was lost, and the staff member handling it. The CRM may send more than this, such as a name or phone number. Puppy does not store those details.</li>
        <li><b>Calls:</b> if the business turns on call analysis, Puppy reads the call’s transcript from the CRM, or has the recording turned into text. AI then reviews the text.</li>
        <li><b>What is kept from a call:</b> its date and length, the lead’s number in the CRM, the staff member’s name, the language, the outcome, a score, a short summary, the worries raised and a tip for the staff member. The AI is told to leave out anything that identifies the person called, and Puppy removes phone numbers and email addresses from what it writes.</li>
        <li><b>What is not kept:</b> Puppy does not store the recording. A transcript or a link to a recording is stored only until the call has been reviewed.</li>
      </ul>
      <p>People may mention personal details during a call, and those details are part of the recording and text sent for review. If you spoke to a business that uses Puppy and want to know about your information or have it deleted, ask that business. You can also write to <Email />, and we will help it answer you.</p>

      <h2 id="google">Information from Google</h2>
      <p>If you connect Google Ads, Puppy reads the email of your Google login, your Google Ads account names, your campaigns and ads, and their daily spend, views, clicks and results. We use this only to show you how your ads are doing, warn you about problems and help you plan your budget.</p>
      <p>Google has one permission for both viewing and managing ads. Puppy uses it only to read. It does not create, change or pause anything in Google Ads.</p>
      <p>We do not send information from your Google account to AI services, sell it, or use it for advertising. Nobody at our company reads it unless you ask us for help, it is needed for security, or the law requires it.</p>
      <p>Puppy’s use and transfer to any other app of information received from Google APIs will adhere to the <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>

      <h2 id="companies">Who else handles it</h2>
      <p>These companies receive information so that Puppy can work:</p>
      <ul>
        <li><b>Hosting and email companies:</b> they store Puppy’s information and deliver its emails.</li>
        <li><b>Anthropic, which makes the Claude AI:</b> for ad ideas, it receives what you ask for, competitor ads, and your best Facebook and Instagram ads with their results. For call analysis, it receives the text of the call.</li>
        <li><b>Sarvam AI:</b> it receives call recordings and turns them into text. It is not used when your CRM already provides a transcript, unless you choose the recording.</li>
        <li><b>SearchAPI.io:</b> it receives the competitors and words you search for, and returns public ads. It does not receive your name or your ad results.</li>
        <li><b>Meta:</b> if you turn on ad creation, it receives the ads you prepare, and your requests to edit, pause or restart ads.</li>
        <li><b>OpenStreetMap:</b> to draw the map when you choose where an ad shows, it receives the names of those cities and states, and the pincodes, from our server. Your browser loads the map pictures from it, so it also receives your internet address. It does not receive your name or your ads.</li>
        <li><b>OpenAI, for ChatGPT Ads:</b> if you turn on ad creation, or pause and restart, it receives the ads you prepare, and your requests to edit, pause or restart ads.</li>
      </ul>
      <p>Some of these companies may handle information outside your country, and may keep it for a time under their own terms. We may also share information when the law requires it. Other businesses using Puppy cannot see yours.</p>

      <h2>Cookies</h2>
      <p>Puppy uses one cookie, which keeps you signed in. Your browser also remembers whether you chose the light or dark theme. There are no advertising or tracking cookies.</p>

      <h2>How long we keep it</h2>
      <p>We keep your information while your account is open, unless you remove it sooner:</p>
      <ul>
        <li><b>When you disconnect an ad login:</b> its access key, ad accounts, ads and daily numbers are deleted straight away.</li>
        <li><b>When you remove your CRM:</b> its key, leads and call reviews are deleted straight away.</li>
        <li><b>When you stop following a competitor:</b> the ads found only for that competitor are deleted straight away.</li>
      </ul>
      <p>Your activity list, alerts, plans, ad ideas and any ads you prepared stay, and may mention a campaign by name or show a figure from it. Ask us if you want these deleted too. Backup copies are deleted after about 14 days.</p>

      <h2 id="delete">How to delete your information</h2>
      <ol>
        <li><b>To remove an ad login and all its ad accounts:</b> sign in, open Ad networks, and choose Disconnect.</li>
        <li><b>To remove your CRM’s leads and call reviews:</b> open Performance, then its settings, and remove the CRM connection.</li>
        <li><b>To delete everything:</b> write to <Email /> from the email you use for Puppy. We will delete your account and its information within 30 days. Backup copies follow about 14 days later.</li>
        <li><b>To end Puppy’s access from the other side:</b> remove Puppy under connected apps in your Facebook or Google account settings. For ChatGPT Ads, delete the API key in your ads account.</li>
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
      <p>Connect only advertising accounts and CRMs that you own or have permission to use. Your agreements with Meta, Google, OpenAI, your CRM and other services still apply. Puppy is not run or endorsed by them.</p>

      <h2>What Puppy does</h2>
      <p>Puppy shows figures supplied by advertising networks and your CRM, and points out things worth checking. Networks correct their figures later, and updates can be delayed, so compare with the network itself before making an important decision. Puppy’s suggestions are not a promise of results, or financial advice.</p>

      <h2>Leads and call recordings</h2>
      <p>If you connect a CRM or turn on call analysis, you are responsible for having the right to share those leads and calls with us and with the companies named in our <Link to="/privacy#companies">privacy policy</Link>. This includes telling the people on the calls, and your staff, that calls are recorded and reviewed with AI, and getting their consent where the law requires it. You must also answer their requests about their information. We will help you do that.</p>

      <h2>Ideas and reviews written by AI</h2>
      <p>AI writes the ad ideas and call reviews, and it can be wrong. Check every fact, price and claim before you use an idea in an ad. Do not make decisions about a staff member’s job or pay from a call score alone.</p>

      <h2>Competitor ads</h2>
      <p>Competitor ads come from public ad libraries and belong to the businesses that made them. Use them to learn, and do not copy their text, pictures, videos or brand names.</p>

      <h2>Ads you create with Puppy</h2>
      <p>Ad creation may not be open to every workspace. If it is open to you and you turn it on, Puppy creates ads in your business’s own Meta or ChatGPT ad account when the workspace owner approves them. Use only accounts and Pages you are allowed to advertise with. Ads are created paused. You decide whether to turn them on, and Meta or OpenAI charges you directly for what they spend. If you raise the budget of an ad that is already on, it can spend more straight away.</p>
      <p>The owner can also pause and restart campaigns, ad sets and ads from Puppy. A restarted ad can spend money straight away. Pausing can take the ad network a short time, and it may charge for what was shown until the ad stops. If it matters, check in the network’s own Ads Manager that the change was made.</p>
      <p>You are responsible for what your ads say and show, for having the right to use the pictures and videos in them, and for following Meta’s advertising rules and the law. Meta may reject an ad. Puppy’s budget limits are checked when an ad is approved. They do not stop spending at Meta, so watch your budgets there too.</p>

      <h2>Fair use</h2>
      <p>Do not try to break into Puppy, overload it, copy it to build a competing service, or use it for anything unlawful. We may suspend an account that does.</p>

      <h2>Your information</h2>
      <p>Your information stays yours. You allow us to handle it so that we can provide Puppy, as our <Link to="/privacy">privacy policy</Link> describes.</p>

      <h2>Availability and ending</h2>
      <p>We work to keep Puppy running, but it may sometimes be unavailable, or lose access to a network for reasons outside our control. You can stop using Puppy and ask us to delete your account at any time. If we close the service, we will give you reasonable notice.</p>

      <h2>Responsibility</h2>
      <p>As far as the law allows, we are not responsible for lost profit or for decisions made using Puppy’s figures or suggestions. Nothing here removes rights that the law does not let you give up.</p>

      <h2>Law and contact</h2>
      <p>Indian law applies, and the courts of {COMPANY.city || '[city]'} will handle disputes. Write to <Email /> with any question.</p>
    </Legal>
  );
}
