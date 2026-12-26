import { Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CreatedAds } from '../components/CreatedAds';

export function CreateAdsPage() {
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Create ads</h1><p className="muted">Fill an ad in once and create it on every platform you choose. Each is created paused, and spends nothing until you turn it on there.</p></div>
        <Link className="btn btn-primary" to="/create/new"><Plus size={16} aria-hidden /> New ad</Link>
      </header>
      <CreatedAds />
    </div>
  );
}
