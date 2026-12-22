import { NETWORKS } from '@puppy/shared';
import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Form } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { errorText } from '../lib/api';
import { Logo, Puppy } from './Logo';

const LIVE = ['meta', 'google'].map((id) => NETWORKS.find((n) => n.id === id)!);
const WALL = ['linkedin', 'flipkart', 'snapchat', 'amazon', 'sharechat', 'x', 'jiohotstar', 'spotify', 'reddit', 'openai', 'zomato', 'pinterest', 'phonepe', 'quora', 'microsoft', 'telegram', 'swiggy', 'taboola']
  .map((id) => NETWORKS.find((n) => n.id === id)!);

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="signin">
      <section className="signin-art">
        <div className="brand"><Puppy size={32} /><span>Puppy Ads <b>AI</b></span></div>
        <div>
          <h1>Every ad account you run, on one page.</h1>
          <p>See what you spend, what it brings back, and where to put money next. Puppy only reads your ad accounts; it never changes them.</p>
          <div className="works">
            <span>Works with</span>
            <ul>{LIVE.map((n) => <li key={n.id}><Logo id={n.id} name={n.name} size={32} />{n.name}</li>)}</ul>
          </div>
        </div>
        <div className="soon">
          <span>Coming later</span>
          <div className="wall" aria-label={`${NETWORKS.length - LIVE.length} more networks are planned`}>{WALL.map((n) => <Logo key={n.id} id={n.id} name={n.name} size={32} />)}</div>
        </div>
      </section>
      <section className="signin-form"><div>{children}<p className="fine"><Link to="/privacy">Privacy policy</Link><Link to="/terms">Terms of service</Link></p></div></section>
    </div>
  );
}

export function PasswordField({ fresh = false, label = 'Password' }: { fresh?: boolean; label?: string }) {
  const [show, setShow] = useState(false);
  return (
    <Form.Group className="mb-3" controlId="password">
      <Form.Label>{label}</Form.Label>
      <div className="pw">
        <Form.Control name="password" type={show ? 'text' : 'password'} required minLength={fresh ? 10 : 1} autoComplete={fresh ? 'new-password' : 'current-password'} aria-describedby={fresh ? 'pw-help' : undefined} />
        <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={19} /> : <Eye size={19} />}</button>
      </div>
      {fresh && <Form.Text id="pw-help">At least 10 characters. Choose a new one, not your Facebook or Google password.</Form.Text>}
    </Form.Group>
  );
}

export function useSubmit(send: (values: Record<string, FormDataEntryValue>) => Promise<unknown>) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await send(Object.fromEntries(new FormData(e.currentTarget))); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return { onSubmit, busy, alert: error && <div className="alert alert-danger" role="alert">{error}</div> };
}
