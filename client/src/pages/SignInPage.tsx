import { Button, Form } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { AuthLayout, PasswordField, useSubmit } from '../components/AuthLayout';
import { http } from '../lib/api';

export function SignInPage({ signup = false, onDone }: { signup?: boolean; onDone: () => Promise<void> }) {
  const { onSubmit, busy, alert } = useSubmit(async (v) => { await http.post(signup ? '/auth/signup' : '/auth/login', v); await onDone(); });
  return (
    <AuthLayout>
      <Form onSubmit={onSubmit}>
        <h2>{signup ? 'Create your account' : 'Sign in'}</h2>
        <p className="muted">{signup ? 'Your business gets its own private workspace. Next, you connect your ad accounts.' : 'Welcome back.'}</p>
        {signup && <>
          <Form.Group className="mb-3" controlId="company"><Form.Label>Business name</Form.Label><Form.Control name="company" required maxLength={80} autoComplete="organization" autoFocus /></Form.Group>
          <Form.Group className="mb-3" controlId="name"><Form.Label>Your name</Form.Label><Form.Control name="name" required maxLength={80} autoComplete="name" /></Form.Group>
        </>}
        <Form.Group className="mb-3" controlId="email"><Form.Label>Email</Form.Label><Form.Control name="email" type="email" required autoComplete="username" autoFocus={!signup} /></Form.Group>
        <PasswordField fresh={signup} />
        {!signup && <p className="forgot"><Link to="/forgot">Forgot your password?</Link></p>}
        {signup && <p className="muted small">By creating an account, you accept the <Link to="/terms">terms</Link> and <Link to="/privacy">privacy policy</Link>.</p>}
        {alert}
        <Button type="submit" size="lg" className="w-100" disabled={busy}>{busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'}</Button>
        <p className="swap">{signup ? <>Already have an account? <Link to="/">Sign in</Link></> : <>New to Puppy? <Link to="/signup">Create an account</Link></>}</p>
      </Form>
    </AuthLayout>
  );
}
