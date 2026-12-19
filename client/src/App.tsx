import type { SessionUser } from '@puppy/shared';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Shell } from './components/Shell';
import { useApi } from './lib/api';
import { AccountsPage } from './pages/AccountsPage';
import { ActivityPage } from './pages/ActivityPage';
import { DashboardPage } from './pages/DashboardPage';
import { NetworksPage } from './pages/NetworksPage';
import { SignInPage } from './pages/SignInPage';

export function App() {
  const { data, error, reload } = useApi<{ user: SessionUser | null }>('/auth/state');
  if (!data) {
    return <div className="full-page">{error ? <div className="text-center"><p>{error}</p><button className="btn btn-primary" onClick={reload}>Try again</button></div> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div>;
  }
  if (!data.user) {
    return (
      <Routes>
        <Route path="/signup" element={<SignInPage key="up" signup onDone={reload} />} />
        <Route path="*" element={<SignInPage key="in" onDone={reload} />} />
      </Routes>
    );
  }
  const owner = data.user.role === 'owner';
  return (
    <Shell user={data.user} onSignOut={reload}>
      <Routes>
        <Route path="/" element={<DashboardPage user={data.user} />} />
        <Route path="/networks" element={<NetworksPage owner={owner} />} />
        <Route path="/connections/:id/accounts" element={owner ? <AccountsPage /> : <Navigate to="/networks" replace />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
