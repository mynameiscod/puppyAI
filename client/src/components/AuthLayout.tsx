import { BarChart3, Eye, EyeOff, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Form } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { errorText } from '../lib/api';
import { ProductShowcase } from './AuthShowcase';
import { BrandLockup } from './Logo';

function Brand({ tone = 'auto' }: { tone?: 'auto' | 'light' }) {
  return (
    <div className="auth-brand">
      <BrandLockup size={44} tone={tone} />
      <p className="auth-tagline">
        <span><i><BarChart3 size={12} aria-hidden /></i>Analytics</span>
        <span className="sep" aria-hidden>|</span>
        <span><i><Sparkles size={12} aria-hidden /></i>AI Recommendations</span>
      </p>
    </div>
  );
}

/** Sign in, sign up and account recovery share this full-screen frame: forest showcase on the left, the form on the right. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-left">
        <Brand tone="light" />
        <ProductShowcase />
      </div>
      <main className="auth-side">
        <div className="auth-top">
          <span className="auth-top-brand"><Brand /></span>
          <p className="auth-readonly"><ShieldCheck size={16} aria-hidden />You approve every change</p>
        </div>
        <div className="auth-center">
          <div className="auth-card">
            {children}
            <p className="auth-note"><Lock size={15} aria-hidden />Nothing changes in your ad accounts without you.</p>
          </div>
          <nav className="auth-links" aria-label="Legal"><Link to="/privacy">Privacy policy</Link><Link to="/terms">Terms of service</Link></nav>
        </div>
        <footer className="auth-foot">© {new Date().getFullYear()} Puppy Ads AI · Savas Tech Solution Private Limited</footer>
      </main>
    </div>
  );
}

export function PasswordField({ fresh = false, label = 'Password', aside }: { fresh?: boolean; label?: string; aside?: ReactNode }) {
  const [show, setShow] = useState(false);
  return (
    <Form.Group className="mb-3" controlId="password">
      <div className="label-row"><Form.Label>{label}</Form.Label>{aside}</div>
      <div className="pw">
        <Form.Control name="password" type={show ? 'text' : 'password'} required minLength={fresh ? 10 : 1} autoComplete={fresh ? 'new-password' : 'current-password'} placeholder={fresh ? 'Choose a password' : 'Enter your password'} aria-describedby={fresh ? 'pw-help' : undefined} />
        <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>{show ? <EyeOff size={19} /> : <Eye size={19} />}</button>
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
