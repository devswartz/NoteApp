// Multi-select chips: node type, relationship type and status. Only the values the graph actually uses are offered.
import { X } from 'lucide-react';
import { EDGE_COLOR, EDGE_TYPE_LABEL, NODE_COLOR, NODE_TYPE_LABEL, STATUS_DOT, STATUS_LABEL, EDGE_TYPES, NODE_TYPES, STATUSES } from './meta.ts';
import { noFilters, setFilters, useFlow, type Filters } from './store.ts';

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flow-filter-group" role="group" aria-label={label}>
      <span className="flow-filter-label">{label}</span>
      {children}
    </div>
  );
}

export function FilterBar() {
  const full = useFlow((s) => s.full);
  const filters = useFlow((s) => s.filters);
  if (!full || (!full.nodes.length && !full.edges.length)) return null;
  const nodeTypes = NODE_TYPES.filter((t) => full.nodes.some((n) => n.type === t));
  const edgeTypes = EDGE_TYPES.filter((t) => full.edges.some((e) => e.type === t));
  const statuses = STATUSES.filter((s) => full.nodes.some((n) => n.status === s) || full.edges.some((e) => e.status === s));
  const active = filters.nodeTypes.length + filters.edgeTypes.length + filters.statuses.length;
  const upd = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });
  return (
    <div className="flow-filters" data-testid="flow-filters">
      <Group label="Node type">
        {nodeTypes.map((t) => (
          <button
            key={t}
            type="button"
            className={`flow-chip ${filters.nodeTypes.includes(t) ? 'is-on' : ''}`}
            aria-pressed={filters.nodeTypes.includes(t)}
            onClick={() => upd({ nodeTypes: toggle(filters.nodeTypes, t) })}
          >
            <i style={{ background: NODE_COLOR[t] }} />
            {NODE_TYPE_LABEL[t]}
          </button>
        ))}
      </Group>
      <Group label="Relationship">
        {edgeTypes.map((t) => (
          <button
            key={t}
            type="button"
            className={`flow-chip ${filters.edgeTypes.includes(t) ? 'is-on' : ''}`}
            aria-pressed={filters.edgeTypes.includes(t)}
            onClick={() => upd({ edgeTypes: toggle(filters.edgeTypes, t) })}
          >
            <i className="is-line" style={{ background: EDGE_COLOR[t] }} />
            {EDGE_TYPE_LABEL[t]}
          </button>
        ))}
      </Group>
      <Group label="Status">
        {statuses.map((s) => (
          <button
            key={s}
            type="button"
            className={`flow-chip ${filters.statuses.includes(s) ? 'is-on' : ''}`}
            aria-pressed={filters.statuses.includes(s)}
            onClick={() => upd({ statuses: toggle(filters.statuses, s) })}
          >
            <i style={{ background: STATUS_DOT[s] }} />
            {STATUS_LABEL[s]}
          </button>
        ))}
      </Group>
      {active > 0 && (
        <button type="button" className="flow-chip is-clear" onClick={() => setFilters(noFilters)}>
          <X size={12} />
          Clear filters
        </button>
      )}
    </div>
  );
}
