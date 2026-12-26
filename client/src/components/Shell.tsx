import type { SessionUser } from '@puppy/shared';
import { Gauge, History, Images, LayoutDashboard, LogOut, Moon, Plug, Settings, Sparkles, SquarePlus, Sun, Telescope } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { errorText, http } from '../lib/api';
import { BrandLockup } from './Logo';

/** On a phone the bottom bar holds six; these move up beside the theme button. */
const TOP_ON_PHONE = ['/activity', '/setup'];
const CREATE = { to: '/create', label: 'Create ads', icon: SquarePlus };
const LINKS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard },
  { to: '/ads', label: 'Ads', icon: Images },
  { to: '/performance', label: 'Performance', icon: Gauge },
  { to: '/competitors', label: 'Competitors', icon: Telescope },
  { to: '/ideas', label: 'Ad ideas', icon: Sparkles },
  { to: '/networks', label: 'Ad networks', icon: Plug },
  { to: '/activity', label: 'Activity', icon: History },
];

function ConfirmReminder({ email }: { email: string }) {
  const [message, setMessage] = useState('');
  const resend = async () => {
    try { await http.post('/auth/confirm/resend'); setMessage('A link is on its way. Check your spam folder too.'); } catch (e) { setMessage(errorText(e)); }
  };
  return (
    <div className="remind" role="status">
      <span><b>Confirm your email.</b> We sent a link to {email}.</span>
      {message ? <span>{message}</span> : <button className="text-btn" onClick={resend}>Send it again</button>}
    </div>
  );
}

export function Shell({ user, canCreate, onSignOut, children }: { user: SessionUser; canCreate: boolean; onSignOut: () => void; children: ReactNode }) {
  const [theme, setTheme] = useState(document.documentElement.getAttribute('data-bs-theme') ?? 'light');
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  const toggle = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-bs-theme', next);
    try { localStorage.setItem('puppy-theme', next); } catch { /* private window: the choice lasts for this visit */ }
    setTheme(next);
  };
  const links = [...LINKS, ...(user.platformAdmin ? [{ to: '/setup', label: 'Setup', icon: Settings }] : [])];
  if (canCreate) links.splice(2, 0, CREATE);
  // Create ads takes the place of Ad networks in the phone's bottom bar.
  const onTop = canCreate ? [...TOP_ON_PHONE, '/networks'] : TOP_ON_PHONE;
  const signOut = async () => { try { await http.post('/auth/logout'); } finally { onSignOut(); } };
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <aside className="side">
        <div className="brand"><BrandLockup /></div>
        <nav aria-label="Main">
          {links.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} className={`side-link${onTop.includes(to) ? ' wide-only' : ''}`}><Icon size={19} aria-hidden /><span>{label}</span></NavLink>
          ))}
        </nav>
        <div className="side-foot">
          {canCreate && <NavLink to="/networks" className="icon-btn phone-only" aria-label="Ad networks" title="Ad networks"><Plug size={18} /></NavLink>}
          <NavLink to="/activity" className="icon-btn phone-only" aria-label="Activity" title="Activity"><History size={18} /></NavLink>
          {user.platformAdmin && <NavLink to="/setup" className="icon-btn phone-only" aria-label="Setup" title="Setup"><Settings size={18} /></NavLink>}
          <div className="who"><strong>{user.tenantName}</strong><small>{user.name}</small></div>
          <button className="icon-btn" onClick={toggle} aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button className="icon-btn" onClick={signOut} aria-label="Sign out"><LogOut size={18} /></button>
        </div>
      </aside>
      <main id="main" tabIndex={-1}>{!user.emailConfirmed && user.canEmail && <ConfirmReminder email={user.email} />}{children}</main>
    </div>
  );
}
