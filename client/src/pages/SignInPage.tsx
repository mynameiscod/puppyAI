import { NETWORKS } from '@puppy/shared';
import { Eye, EyeOff } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Form } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { Logo, Puppy } from '../components/Logo';
import { errorText, http } from '../lib/api';

const WALL = ['meta', 'google', 'linkedin', 'flipkart', 'snapchat', 'amazon', 'sharechat', 'x', 'jiohotstar', 'spotify', 'reddit', 'openai', 'zomato', 'pinterest', 'phonepe', 'quora', 'microsoft', 'telegram', 'swiggy', 'taboola']
  .map((id) => NETWORKS.find((n) => n.id === id)!);

export function SignInPage({ signup = false, onDone }: { signup?: boolean; onDone: () => void }) {
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await http.post(signup ? '/auth/signup' : '/auth/login', Object.fromEntries(new FormData(e.currentTarget)));
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="signin">
      <section className="signin-art">
        <div className="brand"><Puppy size={40} /><span>Puppy Ads <b>AI</b></span></div>
        <div>
          <h1>Every ad account you run, on one page.</h1>
          <p>Connect Meta and Google today. {NETWORKS.length} networks from India and around the world are mapped out for what comes next.</p>
        </div>
        <div className="wall" aria-hidden>{WALL.map((n) => <Logo key={n.id} id={n.id} name={n.name} size={52} />)}</div>
      </section>
      <section className="signin-form">
        <Form onSubmit={submit}>
          <h2>{signup ? 'Create your account' : 'Sign in'}</h2>
          <p className="muted">{signup ? 'Your business gets its own private workspace. Next, you connect your ad accounts.' : 'Welcome back.'}</p>
          {signup && <>
            <Form.Group className="mb-3" controlId="company"><Form.Label>Business name</Form.Label><Form.Control name="company" required maxLength={80} autoComplete="organization" autoFocus /></Form.Group>
            <Form.Group className="mb-3" controlId="name"><Form.Label>Your name</Form.Label><Form.Control name="name" required maxLength={80} autoComplete="name" /></Form.Group>
          </>}
          <Form.Group className="mb-3" controlId="email"><Form.Label>Email</Form.Label><Form.Control name="email" type="email" required autoComplete="username" autoFocus={!signup} /></Form.Group>
          <Form.Group className="mb-3" controlId="password">
            <Form.Label>Password</Form.Label>
            <div className="pw">
              <Form.Control name="password" type={show ? 'text' : 'password'} required minLength={signup ? 10 : 1} autoComplete={signup ? 'new-password' : 'current-password'} aria-describedby={signup ? 'pw-help' : undefined} />
              <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}>{show ? <EyeOff size={19} /> : <Eye size={19} />}</button>
            </div>
            {signup && <Form.Text id="pw-help">At least 10 characters. Choose a new one, not your Facebook or Google password.</Form.Text>}
          </Form.Group>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'}</Button>
          <p className="swap">{signup ? <>Already have an account? <Link to="/">Sign in</Link></> : <>New to Puppy? <Link to="/signup">Create an account</Link></>}</p>
        </Form>
      </section>
    </div>
  );
}
