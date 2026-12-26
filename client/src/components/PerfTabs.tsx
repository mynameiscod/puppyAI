import { NavLink } from 'react-router-dom';

/** The parts of Performance. Each is its own page, so a link opens the right one. */
export function PerfTabs() {
  return (
    <nav className="perf-tabs" aria-label="Performance">
      <NavLink to="/performance" end>Today</NavLink>
      <NavLink to="/performance/leaks">Leaks</NavLink>
      <NavLink to="/performance/calls">Calls</NavLink>
      <NavLink to="/performance/report">Report</NavLink>
      <NavLink to="/performance/plan">Plan a batch</NavLink>
    </nav>
  );
}
