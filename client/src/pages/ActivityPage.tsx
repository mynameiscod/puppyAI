import type { ActivityDto } from '@puppy/shared';
import { useApi } from '../lib/api';

const when = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export function ActivityPage() {
  const { data, error, reload } = useApi<ActivityDto[]>('/activity');
  return (
    <div className="page narrow">
      <header className="page-head"><div><h1>Activity</h1><p className="muted">Who connected or removed an account, and when.</p></div></header>
      {error && <div className="alert alert-danger">{error} <button className="btn btn-link p-0" onClick={reload}>Try again</button></div>}
      {data && (data.length
        ? <ul className="panel log">{data.map((r) => <li key={r.id}><span><strong>{r.text}</strong><small className="muted">{r.actor}</small></span><time className="muted" dateTime={r.at}>{when.format(new Date(r.at))}</time></li>)}</ul>
        : <div className="panel empty"><p>Nothing yet. Connecting an account will be recorded here.</p></div>)}
    </div>
  );
}
