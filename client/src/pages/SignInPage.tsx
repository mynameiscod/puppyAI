import { NETWORKS } from '@puppy/shared';
import { useState, type FormEvent } from 'react';
import { Button, Form } from 'react-bootstrap';
import { Logo, Puppy } from '../components/Logo';
import { errorText, http } from '../lib/api';

const WALL = ['meta', 'google', 'linkedin', 'flipkart', 'snapchat', 'amazon', 'sharechat', 'x', 'jiohotstar', 'spotify', 'reddit', 'openai', 'zomato', 'pinterest', 'phonepe', 'quora', 'microsoft', 'telegram', 'swiggy', 'taboola']
  .map((id) => NETWORKS.find((n) => n.id === id)!);

export function SignInPage({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await http.post(setup ? '/auth/setup' : '/auth/login', Object.fromEntries(new FormData(e.currentTarget)));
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
          <h2>{setup ? 'Create your workspace' : 'Sign in'}</h2>
          <p className="muted">{setup ? 'You will be the owner, the only person who can connect accounts.' : 'Welcome back.'}</p>
          {setup && <>
            <Form.Group className="mb-3" controlId="company"><Form.Label>Business name</Form.Label><Form.Control name="company" required maxLength={80} autoComplete="organization" autoFocus /></Form.Group>
            <Form.Group className="mb-3" controlId="name"><Form.Label>Your name</Form.Label><Form.Control name="name" required maxLength={80} autoComplete="name" /></Form.Group>
          </>}
          <Form.Group className="mb-3" controlId="email"><Form.Label>Email</Form.Label><Form.Control name="email" type="email" required autoComplete="username" autoFocus={!setup} /></Form.Group>
          <Form.Group className="mb-3" controlId="password">
            <Form.Label>Password</Form.Label>
            <Form.Control name="password" type="password" required minLength={setup ? 10 : 1} autoComplete={setup ? 'new-password' : 'current-password'} aria-describedby={setup ? 'pw-help' : undefined} />
            {setup && <Form.Text id="pw-help">At least 10 characters.</Form.Text>}
          </Form.Group>
          {error && <div className="alert alert-danger" role="alert">{error}</div>}
          <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : setup ? 'Create workspace' : 'Sign in'}</Button>
        </Form>
      </section>
    </div>
  );
}
