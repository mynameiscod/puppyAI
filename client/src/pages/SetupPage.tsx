import type { SetupDto, SetupGroup } from '@puppy/shared';
import { Check, Copy, Eye, EyeOff, Headphones, Mail, Sparkles, SquarePlus, Telescope } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, Form, Modal } from 'react-bootstrap';
import { Logo } from '../components/Logo';
import { useSubmit } from '../components/AuthLayout';
import { errorText, http, useApi } from '../lib/api';

type Saved = Record<string, string | true>;

const Out = ({ to, children }: { to: string; children: ReactNode }) => <a href={to} target="_blank" rel="noreferrer">{children}</a>;

function CopyRow({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const copy = async () => { try { await navigator.clipboard.writeText(value); setState('done'); } catch { setState('failed'); } };
  return (
    <div className="copy">
      <code>{value}</code>
      <Button size="sm" variant="outline-secondary" onClick={copy} aria-label={`Copy the ${label}`}>{state === 'done' ? <><Check size={15} /> Copied</> : state === 'failed' ? 'Select and copy it' : <><Copy size={15} /> Copy</>}</Button>
    </div>
  );
}

function Field({ name, label, saved, secret = false, ...rest }: { name: string; label: string; saved: Saved; secret?: boolean; placeholder?: string; type?: string }) {
  const [show, setShow] = useState(false);
  const kept = secret && saved[name] === true;
  const input = (
    <Form.Control name={name} required={!kept} maxLength={500} autoComplete={secret ? 'new-password' : 'off'} spellCheck={false}
      defaultValue={secret ? '' : String(saved[name] ?? '')} {...rest} type={secret && !show ? 'password' : rest.type ?? 'text'}
      placeholder={kept ? 'Saved. Leave empty to keep it.' : rest.placeholder} />
  );
  return (
    <Form.Group className="mb-3" controlId={name}>
      <Form.Label>{label}</Form.Label>
      {secret ? <div className="pw">{input}<button type="button" onClick={() => setShow(!show)} aria-label={show ? `Hide ${label}` : `Show ${label}`}>{show ? <EyeOff size={19} /> : <Eye size={19} />}</button></div> : input}
    </Form.Group>
  );
}

function Group({ id, title, purpose, icon, ready, done, button = 'Check and save', steps, children, onSaved }: {
  id: SetupGroup; title: string; purpose: string; icon: ReactNode; ready: boolean; done: string; button?: string; steps: ReactNode; children: ReactNode; onSaved: () => Promise<void>;
}) {
  const [saved, setSaved] = useState(false);
  // A new version redraws the boxes, so a secret does not stay in the page after it is saved.
  const [version, setVersion] = useState(0);
  const { onSubmit, busy, alert } = useSubmit(async (values) => { setSaved(false); await http.put(`/setup/${id}`, values); setSaved(true); await onSaved(); setVersion((v) => v + 1); });
  return (
    <details className="panel setup" open={!ready || saved || undefined}>
      <summary>
        {icon}
        <div><h2>{title}</h2><small className="muted">{purpose}</small></div>
        <span className={`pill ${ready ? 'good' : 'warn'}`}>{ready ? 'Ready' : 'Not set up'}</span>
      </summary>
      <div className="setup-body">
        {steps}
        <Form onSubmit={onSubmit}>
          <div key={version}>{children}</div>
          {alert}
          {saved && !busy && <div className="alert alert-success" role="status">{done}</div>}
          <Button type="submit" disabled={busy}>{busy ? 'Checking…' : button}</Button>
        </Form>
      </div>
    </details>
  );
}

/** Opens ad creation to every company, or keeps it to Puppy admins. */
function AdCreation({ open, onSaved }: { open: boolean; onSaved: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (next: boolean) => {
    setBusy(true); setError('');
    try { await http.put('/setup/ad-creation', { open: next }); await onSaved(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); setAsking(false); }
  };
  return (
    <section className="panel setup-switch" aria-labelledby="open-title">
      <span className="mail-icon"><SquarePlus size={24} aria-hidden /></span>
      <div>
        <h2 id="open-title">Ad creation for customers</h2>
        <small className="muted">{open ? 'On. Every company owner can create, pause and restart ads in their own Meta and ChatGPT ad accounts, and edit ChatGPT ads, after turning it on for each one.' : 'Off. Only Puppy admins can create, edit, pause and restart ads. Turn it on after Meta approves the ad creation permissions for your app.'}</small>
        {error && <p className="text-danger small mb-0" role="alert">{error}</p>}
      </div>
      <Form.Check type="switch" id="ad-creation" aria-labelledby="open-title" checked={open} disabled={busy} onChange={() => (open ? void save(false) : setAsking(true))} />
      <Modal show={asking} onHide={() => !busy && setAsking(false)} centered aria-labelledby="open-ask">
        <Modal.Header closeButton><Modal.Title id="open-ask">Let all customers create ads?</Modal.Title></Modal.Header>
        <Modal.Body>
          <p>Every company owner will see <b>Create ads</b>. They create ads in their own Meta and ChatGPT ad accounts, paused, and pay Meta and OpenAI themselves. They can also pause and restart those ads, and edit their ChatGPT ads.</p>
          <p className="mb-0">Check first that Meta has approved the ad creation permissions for your app. Until then, customers get stuck on Meta’s sign-in page. You can turn this off again at any time.</p>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" disabled={busy} onClick={() => setAsking(false)}>Not yet</Button>
          <Button disabled={busy} onClick={() => save(true)}>{busy ? 'Saving…' : 'Yes, turn it on'}</Button>
        </Modal.Footer>
      </Modal>
    </section>
  );
}

const SERVICES: Record<string, { label: string; host: string; help: string }> = {
  hostinger: { label: 'Hostinger email', host: 'smtp.hostinger.com', help: 'Use the full email address and the password of the mailbox. You can create a mailbox in Hostinger under Emails.' },
  gmail: { label: 'Gmail or Google Workspace', host: 'smtp.gmail.com', help: 'Your normal password will not work. Create an app password in your Google account under Security, and paste it here.' },
  zoho: { label: 'Zoho Mail (India)', host: 'smtp.zoho.in', help: 'Use the full email address. If you use two-step sign-in, create an app password in Zoho.' },
  other: { label: 'Another service', host: '', help: 'Your email service lists these under SMTP settings.' },
};

function EmailFields({ saved }: { saved: Saved }) {
  const [service, setService] = useState(() => (saved.SMTP_HOST ? Object.keys(SERVICES).find((k) => SERVICES[k]!.host === saved.SMTP_HOST) ?? 'other' : 'hostinger'));
  const [address, setAddress] = useState(String(saved.SMTP_USER ?? ''));
  const s = SERVICES[service]!;
  return (
    <>
      <Form.Group className="mb-3" controlId="service"><Form.Label>Where is your mailbox?</Form.Label>
        <Form.Select value={service} onChange={(e) => setService(e.target.value)}>{Object.entries(SERVICES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Form.Select>
        <Form.Text>{s.help}</Form.Text>
      </Form.Group>
      {service === 'other' ? <>
        <Field name="SMTP_HOST" label="Mail server" saved={saved} placeholder="smtp.example.com" />
        <Field name="SMTP_PORT" label="Port" saved={{ SMTP_PORT: '465', ...saved }} />
        <Field name="SMTP_USER" label="User name" saved={saved} />
        <Field name="MAIL_FROM" label="Send emails from" saved={saved} type="email" placeholder="hello@example.com" />
      </> : <>
        <input type="hidden" name="SMTP_HOST" value={s.host} /><input type="hidden" name="SMTP_PORT" value="465" /><input type="hidden" name="MAIL_FROM" value={address} />
        <Form.Group className="mb-3" controlId="SMTP_USER"><Form.Label>Email address</Form.Label><Form.Control name="SMTP_USER" type="email" required autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} /></Form.Group>
      </>}
      <Field name="SMTP_PASS" label="Password" saved={saved} secret />
    </>
  );
}

export function SetupPage() {
  const { data, error, reload } = useApi<SetupDto>('/setup');
  return (
    <div className="page narrow">
      <div className="page-head"><div><h1>Setup</h1><p className="muted">You do this once. Your customers never see this page: they click Connect and sign in to Meta or Google.</p></div></div>
      {error && <div className="alert alert-danger">{error} <button className="btn btn-link p-0" onClick={reload}>Try again</button></div>}
      {data && <>
        <Group id="meta" title="Meta sign-in" purpose="Facebook and Instagram ads" icon={<Logo id="meta" name="Meta" size={48} />} ready={data.groups.meta.ready} onSaved={reload}
          done="Meta accepted these keys. Go to Ad networks and click Connect Meta."
          steps={<>
            <ol>
              <li><Out to="https://developers.facebook.com/apps">Open your apps on Meta</Out> and sign in with Facebook. Choose your app. If the list is empty, click <b>Create app</b> and pick the choice about ads or the Marketing API.</li>
              <li>In the app, open <b>Facebook Login for Business</b>, then <b>Settings</b>. If it is not in the menu, add it from the Dashboard with <b>Set up</b>. Paste this address under <b>Valid OAuth Redirect URIs</b> and save:<CopyRow value={data.redirect.meta} label="Meta return address" /></li>
              <li>Open <b>App settings</b>, then <b>Basic</b>. Add this under <b>App domains</b>:<CopyRow value={new URL(data.appUrl).hostname} label="app domain" />Paste this under <b>Privacy Policy URL</b>, unless another tool uses this app, and save:<CopyRow value={`${data.appUrl}/privacy`} label="privacy policy address" /></li>
              <li>On the same page, copy the <b>App ID</b>. Click <b>Show</b> beside <b>App secret</b> and copy it too. Do not click Reset if another tool uses this app.</li>
            </ol>
            {data.groups.meta.ready && <p className="note mb-3">If you change to a different app, everyone must connect Meta again.</p>}
          </>}>
          <Field name="META_APP_ID" label="App ID" saved={data.groups.meta.saved} placeholder="Numbers only" />
          <Field name="META_APP_SECRET" label="App secret" saved={data.groups.meta.saved} secret />
        </Group>

        <AdCreation open={data.adCreationOpen} onSaved={reload} />
        <Group id="google" title="Google sign-in" purpose="Google Search, YouTube and Display ads" icon={<Logo id="google" name="Google" size={48} />} ready={data.groups.google.ready} onSaved={reload}
          done="Google accepted the ID and secret. The developer token is checked when you connect your first account: go to Ad networks and click Connect Google."
          steps={<>
            <ol>
              <li><Out to="https://console.cloud.google.com/apis/library/googleads.googleapis.com">Open the Google Ads API page</Out>, choose your project at the top, and click <b>Enable</b>.</li>
              <li><Out to="https://console.cloud.google.com/apis/credentials">Open Credentials</Out>. Choose your OAuth client, or click <b>Create credentials</b>, <b>OAuth client ID</b>, <b>Web application</b>.</li>
              <li>Paste this address under <b>Authorised redirect URIs</b> and save:<CopyRow value={data.redirect.google} label="Google return address" /></li>
              <li>Copy the <b>Client ID</b> and <b>Client secret</b> from the same page.</li>
              <li><Out to="https://ads.google.com/aw/apicenter">Open the API Center in Google Ads</Out>, signed in with your <b>manager account</b>, and copy the <b>Developer token</b>. If its access level says Test account, apply for <b>Basic access</b> there, or real accounts cannot be read.</li>
            </ol>
            {data.groups.google.ready && <p className="note mb-3">If you change to a different client, everyone must connect Google again.</p>}
          </>}>
          <Field name="GOOGLE_CLIENT_ID" label="Client ID" saved={data.groups.google.saved} placeholder="Ends with .apps.googleusercontent.com" />
          <Field name="GOOGLE_CLIENT_SECRET" label="Client secret" saved={data.groups.google.saved} secret />
          <Field name="GOOGLE_ADS_DEVELOPER_TOKEN" label="Developer token" saved={data.groups.google.saved} secret />
        </Group>

        <Group id="email" title="Email" purpose="Sends password and confirmation links" icon={<span className="mail-icon"><Mail size={24} aria-hidden /></span>} ready={data.groups.email.ready} onSaved={reload}
          done="It works. We sent a test email to you. Check your spam folder if you do not see it." button="Send a test and save"
          steps={<p className="muted">Choose the mailbox that Puppy sends from. We send you a test email, and save only if it goes through.</p>}>
          <EmailFields saved={data.groups.email.saved} />
        </Group>
        <Group id="research" title="Competitor search" purpose="Finds competitor ads on Facebook, Instagram and Google" icon={<span className="mail-icon"><Telescope size={24} aria-hidden /></span>} ready={data.groups.research.ready} onSaved={reload}
          done="SearchAPI.io accepted the key. Open Competitors to follow keywords and competitors."
          steps={<>
            <ol>
              <li><Out to="https://www.searchapi.io/">Open SearchAPI.io</Out> and create an account. It includes 100 free searches. The Developer plan costs $40 a month for 10,000 searches.</li>
              <li>Open your <b>Dashboard</b> there and copy your <b>API key</b>.</li>
            </ol>
            <p className="note mb-3">Checking the key uses one search. A keyword uses 3 searches the first time, a competitor up to 10, and then each uses 1 a night.</p>
          </>}>
          <Field name="SEARCHAPI_KEY" label="SearchAPI.io key" saved={data.groups.research.saved} secret />
        </Group>
        <Group id="ai" title="AI ad ideas" purpose="Claude writes ad ideas from what works for competitors and for you" icon={<span className="mail-icon"><Sparkles size={24} aria-hidden /></span>} ready={data.groups.ai.ready} onSaved={reload}
          done="Anthropic accepted the key. Open Ad ideas to ask Claude for ideas."
          steps={<>
            <ol>
              <li><Out to="https://console.anthropic.com/">Open the Anthropic Console</Out> and sign in or create an account. This is separate from a claude.ai account.</li>
              <li>Click <b>Add funds</b> at the top and add credit. $10 is enough for about 40 sets of ideas.</li>
              <li>Open <b>Keys</b> in the menu, click <b>Create key</b>, choose <b>Somewhere else</b> if asked, name it "Puppy", and copy it. It starts with sk-ant- and is shown only once.</li>
            </ol>
            <p className="note mb-3">Checking the key is free. Each set of 4 ideas costs about 15 to 30 rupees, and owners can ask for up to 10 sets a day.</p>
          </>}>
          <Field name="ANTHROPIC_API_KEY" label="Anthropic API key" saved={data.groups.ai.saved} secret />
        </Group>
        <Group id="speech" title="Call analysis" purpose="Sarvam turns recorded counsellor calls in Telugu and English into text, for Claude to review" icon={<span className="mail-icon"><Headphones size={24} aria-hidden /></span>} ready={data.groups.speech.ready} onSaved={reload}
          done="Sarvam accepted the key. Owners can now add their calls address under Performance, Settings and CRM."
          steps={<>
            <ol>
              <li><Out to="https://dashboard.sarvam.ai/">Open the Sarvam dashboard</Out> and sign in or create an account. New accounts get ₹100 of free credit.</li>
              <li>Add credit. Speech to text with the two speakers told apart costs about ₹0.65 a minute of audio.</li>
              <li>In the account settings, <b>turn off the use of your data to train Sarvam's models</b>, and set your data to be kept for the shortest time offered. Calls hold students' voices, so do this before the first call is sent.</li>
              <li>Open <b>API keys</b>, create a key named "Puppy", and copy it.</li>
            </ol>
            <p className="note mb-3">Checking the key turns one second of silence into text, which costs a fraction of a paisa. Claude's review of each call uses the Anthropic key above, at about ₹0.8 a minute of call.</p>
          </>}>
          <Field name="SARVAM_API_KEY" label="Sarvam API key" saved={data.groups.speech.saved} secret />
        </Group>
        <p className="muted small mt-4">Keys are stored encrypted. Saved secrets are never shown again, not even to you.</p>
      </>}
    </div>
  );
}
