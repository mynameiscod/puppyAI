import { ArrowRight } from 'lucide-react';
import { Button, Form } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { AuthLayout, PasswordField, useSubmit } from '../components/AuthLayout';
import { http } from '../lib/api';

export function SignInPage({ signup = false, onDone }: { signup?: boolean; onDone: () => Promise<void> }) {
  const { onSubmit, busy, alert } = useSubmit(async (v) => { await http.post(signup ? '/auth/signup' : '/auth/login', v); await onDone(); });
  return (
    <AuthLayout>
      <Form onSubmit={onSubmit}>
        <h1>{signup ? 'Create your account' : 'Welcome back'}</h1>
        <p className="auth-sub">{signup ? 'Your business gets its own private workspace. Next, you connect your ad accounts.' : 'Sign in to your advertising workspace.'}</p>
        {signup && <>
          <Form.Group className="mb-3" controlId="company"><Form.Label>Business name</Form.Label><Form.Control name="company" required maxLength={80} autoComplete="organization" autoFocus /></Form.Group>
          <Form.Group className="mb-3" controlId="name"><Form.Label>Your name</Form.Label><Form.Control name="name" required maxLength={80} autoComplete="name" /></Form.Group>
        </>}
        <Form.Group className="mb-3" controlId="email"><Form.Label>Work email</Form.Label><Form.Control name="email" type="email" required autoComplete="username" autoFocus={!signup} placeholder="you@company.com" /></Form.Group>
        <PasswordField fresh={signup} aside={signup ? undefined : <Link className="forgot" to="/forgot">Forgot password?</Link>} />
        {signup && <p className="muted small">By creating an account, you accept the <Link to="/terms">terms</Link> and <Link to="/privacy">privacy policy</Link>.</p>}
        {alert}
        <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : <>{signup ? 'Create account' : 'Sign in'}<ArrowRight size={18} aria-hidden /></>}</Button>
        <p className="swap">{signup ? <>Already have an account? <Link to="/signin">Sign in</Link></> : <>New to Puppy? <Link to="/signup">Create an account</Link></>}</p>
      </Form>
    </AuthLayout>
  );
}
