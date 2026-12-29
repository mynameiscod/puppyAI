import { useEffect, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthLayout, PasswordField, useSubmit } from '../components/AuthLayout';
import { errorText, http } from '../lib/api';

export function ForgotPage() {
  const [sentTo, setSentTo] = useState('');
  const { onSubmit, busy, alert } = useSubmit(async (v) => { await http.post('/auth/forgot', v); setSentTo(String(v.email)); });
  if (sentTo) {
    return (
      <AuthLayout>
        <h1>Check your email</h1>
        <p>If <b>{sentTo}</b> has a Puppy account, a link to choose a new password is on its way. It works for one hour.</p>
        <p className="muted">Nothing after a few minutes? Look in your spam folder, and check that you used the right email.</p>
        <Button variant="outline-secondary" onClick={() => setSentTo('')}>Try another email</Button>
        <p className="swap"><Link to="/signin">Back to sign in</Link></p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout>
      <Form onSubmit={onSubmit}>
        <h1>Forgot your password?</h1>
        <p className="auth-sub">Enter the email you use for Puppy. We will send you a link to choose a new one.</p>
        <Form.Group className="mb-3" controlId="email"><Form.Label>Work email</Form.Label><Form.Control name="email" type="email" required autoComplete="username" autoFocus placeholder="you@company.com" /></Form.Group>
        {alert}
        <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : 'Send the link'}</Button>
        <p className="swap"><Link to="/signin">Back to sign in</Link></p>
      </Form>
    </AuthLayout>
  );
}

export function ResetPage({ onDone }: { onDone: () => Promise<void> }) {
  const token = useLocation().hash.slice(1);
  const navigate = useNavigate();
  const { onSubmit, busy, alert } = useSubmit(async (v) => {
    await http.post('/auth/reset', { ...v, token });
    await onDone();
    navigate('/', { replace: true });
  });
  return (
    <AuthLayout>
      <Form onSubmit={onSubmit}>
        <h1>Choose a new password</h1>
        <p className="auth-sub">You will be signed out on every other device.</p>
        <PasswordField fresh label="New password" />
        {alert}
        <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : 'Save and sign in'}</Button>
        <p className="swap">Link not working? <Link to="/forgot">Get a new one</Link></p>
      </Form>
    </AuthLayout>
  );
}

export function ConfirmPage({ onDone }: { onDone: () => Promise<void> }) {
  const token = useLocation().hash.slice(1);
  const [state, setState] = useState<'busy' | 'ok' | 'failed'>('busy');
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let current = true;
    http.post('/auth/confirm', { token })
      .then(async () => { await onDone(); if (current) setState('ok'); })
      .catch((e) => { if (current) { setProblem(errorText(e)); setState('failed'); } });
    return () => { current = false; };
  }, [token, onDone]);
  return (
    <AuthLayout>
      <div role="status">
        <h1>{state === 'busy' ? 'Confirming your email…' : state === 'ok' ? 'Your email is confirmed' : 'We could not confirm your email'}</h1>
        {state === 'ok' && <p>Thank you. You can now reset your password by email if you ever forget it.</p>}
        {state === 'failed' && <p>{problem}</p>}
      </div>
      {state !== 'busy' && <Link className="btn btn-primary btn-lg w-100 mt-2" to="/signin">Continue to Puppy</Link>}
    </AuthLayout>
  );
}
