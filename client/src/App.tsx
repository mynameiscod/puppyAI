import type { SessionUser } from '@puppy/shared';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Shell } from './components/Shell';
import { useApi } from './lib/api';
import { AccountsPage } from './pages/AccountsPage';
import { ActivityPage } from './pages/ActivityPage';
import { AdsPage } from './pages/AdsPage';
import { CompetitorsPage } from './pages/CompetitorsPage';
import { CreateAdPage } from './pages/CreateAdPage';
import { CreateAdsPage } from './pages/CreateAdsPage';
import { DashboardPage } from './pages/DashboardPage';
import { HomePage } from './pages/HomePage';
import { IdeasPage } from './pages/IdeasPage';
import { PrivacyPage, TermsPage } from './pages/LegalPages';
import { NetworksPage } from './pages/NetworksPage';
import { PerformancePage } from './pages/PerformancePage';
import { PerformanceSettingsPage } from './pages/PerformanceSettingsPage';
import { PlanPage } from './pages/PlanPage';
import { LeaksPage } from './pages/LeaksPage';
import { CallsPage } from './pages/CallsPage';
import { ReportPage } from './pages/ReportPage';
import { ConfirmPage, ForgotPage, ResetPage } from './pages/RecoverPages';
import { SetupPage } from './pages/SetupPage';
import { SignInPage } from './pages/SignInPage';

export function App() {
  const { pathname } = useLocation();
  const { data, error, reload } = useApi<{ user: SessionUser | null }>('/auth/state');
  // Readable by anyone, even while the server is busy. Meta and Google check these pages.
  if (pathname === '/privacy') return <PrivacyPage />;
  if (pathname === '/terms') return <TermsPage />;
  if (!data) {
    return <div className="full-page">{error ? <div className="text-center"><p>{error}</p><button className="btn btn-primary" onClick={reload}>Try again</button></div> : <div className="spinner-border text-primary" role="status"><span className="visually-hidden">Loading</span></div>}</div>;
  }
  // Links from an email open the same way whether or not this browser is signed in.
  if (pathname === '/reset') return <ResetPage onDone={reload} />;
  if (pathname === '/confirm') return <ConfirmPage onDone={reload} />;
  if (!data.user) {
    return (
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/signup" element={<SignInPage key="up" signup onDone={reload} />} />
        <Route path="/forgot" element={<ForgotPage />} />
        <Route path="*" element={<SignInPage key="in" onDone={reload} />} />
      </Routes>
    );
  }
  const owner = data.user.role === 'owner';
  // Only Puppy admins until ad creation is opened to customers in Setup. The server decides, and checks it again.
  const canCreate = data.user.canCreateAds;
  return (
    <Shell user={data.user} canCreate={canCreate} onSignOut={reload}>
      <Routes>
        <Route path="/" element={<DashboardPage user={data.user} />} />
        <Route path="/ads" element={<AdsPage canCreate={canCreate} />} />
        <Route path="/create" element={canCreate ? <CreateAdsPage /> : <Navigate to="/ads" replace />} />
        <Route path="/create/new/:draftId?" element={owner ? <CreateAdPage canCreate={canCreate} /> : <Navigate to="/ads" replace />} />
        <Route path="/performance" element={<PerformancePage owner={owner} />} />
        <Route path="/performance/leaks" element={<LeaksPage owner={owner} />} />
        <Route path="/performance/calls" element={<CallsPage owner={owner} />} />
        <Route path="/performance/report" element={<ReportPage owner={owner} />} />
        <Route path="/performance/plan" element={<PlanPage owner={owner} canCreate={canCreate} />} />
        <Route path="/performance/settings" element={owner ? <PerformanceSettingsPage canCreate={canCreate} /> : <Navigate to="/performance" replace />} />
        <Route path="/competitors" element={<CompetitorsPage owner={owner} admin={data.user.platformAdmin} />} />
        <Route path="/ideas" element={<IdeasPage owner={owner} admin={data.user.platformAdmin} canCreate={canCreate} />} />
        <Route path="/networks" element={<NetworksPage owner={owner} admin={data.user.platformAdmin} canCreate={canCreate} />} />
        <Route path="/connections/:id/accounts" element={owner ? <AccountsPage /> : <Navigate to="/networks" replace />} />
        {data.user.platformAdmin && <Route path="/setup" element={<SetupPage />} />}
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}
