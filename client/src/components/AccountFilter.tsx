import { networkName, type LiveNetwork } from '@puppy/shared';
import { Layers } from 'lucide-react';
import { Dropdown } from 'react-bootstrap';
import { Logo } from './Logo';

type Choice = { id: string; name: string; network: LiveNetwork };

/** One filter for the whole page, so every number on it always describes the same accounts. */
export function AccountFilter({ choices, value, onChange }: { choices: Choice[]; value: string[]; onChange: (ids: string[]) => void }) {
  const toggle = (id: string) => {
    const base = value.length ? value : choices.map((c) => c.id);
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    onChange(next.length === choices.length ? [] : next);
  };
  const only = choices.filter((c) => value.includes(c.id));
  return (
    <Dropdown autoClose="outside">
      <Dropdown.Toggle variant="outline-secondary"><Layers size={16} aria-hidden /> {!only.length ? `All ${choices.length} accounts` : only.length === 1 ? only[0]!.name : `${only.length} of ${choices.length} accounts`}</Dropdown.Toggle>
      <Dropdown.Menu align="end" className="pick-menu">
        <button className="text-btn" disabled={!value.length} onClick={() => onChange([])}>Show all accounts</button>
        {choices.map((c) => {
          const on = !value.length || value.includes(c.id);
          return (
            <div key={c.id} className="pick-row">
              <label><input className="form-check-input" type="checkbox" checked={on} disabled={on && value.length === 1} onChange={() => toggle(c.id)} /><Logo id={c.network} name={networkName(c.network)} size={24} /><span>{c.name}</span></label>
              <button className="text-btn" onClick={() => onChange([c.id])} aria-label={`Show only ${c.name}`}>Only</button>
            </div>
          );
        })}
      </Dropdown.Menu>
    </Dropdown>
  );
}
