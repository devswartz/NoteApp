// The right-hand panel: inspect and edit the selected node or relationship. Text fields commit when they lose focus
// (or on Enter), selects commit at once. Every field is a draft that follows the stored value when it changes.
import { useEffect, useId, useState } from 'react';
import { ArrowLeft, ArrowLeftRight, ArrowRight, Plus, Trash2, X } from 'lucide-react';
import type { FlowEdge, FlowEdgeType, FlowLink, FlowNode, FlowNodeType, FlowStatus } from '../../shared/flow.ts';
import { Badge, Button, IconButton, Input } from '../components/ui.tsx';
import { confirmDialog } from '../components/shell/dialogs.tsx';
import { EDGE_COLOR, NODE_COLOR, EDGE_TYPES, EDGE_TYPE_LABEL, NODE_TYPES, NODE_TYPE_LABEL, STATUSES, STATUS_LABEL, edgeTypeName, nodeTypeName } from './meta.ts';
import { NODE_ICON } from './nodes/FlowNodeCard.tsx';
import { removeEdge, removeNode, reverseEdge, select, updateEdge, updateNode, useFlow } from './store.ts';

// ───────────── Field helpers ─────────────

function useDraft<T>(value: T) {
  const [draft, setDraft] = useState(value);
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setDraft(value), [key]);
  return [draft, setDraft] as const;
}

function TextField({ label, value, onCommit, disabled, placeholder }: { label: string; value: string; onCommit: (v: string) => void; disabled?: boolean; placeholder?: string }) {
  const [v, setV] = useDraft(value);
  const commit = () => v !== value && onCommit(v);
  return (
    <Input
      label={label}
      value={v}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

function AreaField({ label, value, onCommit, disabled, rows = 3, mono }: { label: string; value: string; onCommit: (v: string) => void; disabled?: boolean; rows?: number; mono?: boolean }) {
  const [v, setV] = useDraft(value);
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className={`input flow-area ${mono ? 'is-mono' : ''}`}
        rows={rows}
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== value && onCommit(v)}
      />
    </div>
  );
}

function SelectField<T extends string>({ label, value, options, onCommit, disabled }: { label: string; value: T; options: { value: T; label: string }[]; onCommit: (v: T) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="input" value={value} disabled={disabled} onChange={(e) => onCommit(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function MetadataField({ value, onCommit, disabled }: { value: Record<string, unknown>; onCommit: (v: Record<string, unknown>) => void; disabled?: boolean }) {
  const pretty = Object.keys(value).length ? JSON.stringify(value, null, 2) : '';
  const [text, setText] = useDraft(pretty);
  const [error, setError] = useState('');
  const id = useId();
  const commit = () => {
    if (text === pretty) return setError('');
    let parsed: unknown;
    try {
      parsed = text.trim() ? JSON.parse(text) : {};
    } catch {
      return setError('Not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return setError('Metadata must be a JSON object');
    setError('');
    onCommit(parsed as Record<string, unknown>);
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        Metadata (JSON)
      </label>
      <textarea
        id={id}
        className={`input flow-area is-mono ${error ? 'is-invalid' : ''}`}
        rows={4}
        spellCheck={false}
        placeholder={'{ "owner": "platform-team" }'}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
      />
      {error && <div className="field-hint is-error">{error}</div>}
    </div>
  );
}

function LinksField({ value, onCommit, disabled }: { value: FlowLink[]; onCommit: (v: FlowLink[]) => void; disabled?: boolean }) {
  const [rows, setRows] = useDraft(value);
  const commit = (next: FlowLink[]) => {
    const clean = next.filter((l) => l.url.trim()).map((l) => (l.label?.trim() ? { label: l.label.trim(), url: l.url.trim() } : { url: l.url.trim() }));
    if (JSON.stringify(clean) !== JSON.stringify(value)) onCommit(clean);
  };
  return (
    <div className="field">
      <span className="field-label">Links</span>
      {rows.map((l, i) => (
        <div className="flow-link-row" key={i}>
          <input
            className="input input-sm"
            aria-label="Link label"
            placeholder="Label"
            value={l.label ?? ''}
            disabled={disabled}
            onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))}
            onBlur={() => commit(rows)}
          />
          <input
            className="input input-sm"
            aria-label="Link URL"
            placeholder="https://…"
            value={l.url}
            disabled={disabled}
            onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))}
            onBlur={() => commit(rows)}
          />
          <IconButton
            label="Remove link"
            size="sm"
            disabled={disabled}
            onClick={() => {
              const next = rows.filter((_, j) => j !== i);
              setRows(next);
              commit(next);
            }}
          >
            <X size={14} />
          </IconButton>
        </div>
      ))}
      {!disabled && (
        <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setRows([...rows, { url: '' }])}>
          Add link
        </Button>
      )}
    </div>
  );
}

const nodeTypeOptions = NODE_TYPES.map((t) => ({ value: t, label: NODE_TYPE_LABEL[t] }));
const edgeTypeOptions = EDGE_TYPES.map((t) => ({ value: t, label: EDGE_TYPE_LABEL[t] }));
const statusOptions = STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }));

// ───────────── Panel ─────────────

export function SidePanel({ canEdit, onAddRelationship }: { canEdit: boolean; onAddRelationship: (sourceId?: string) => void }) {
  const full = useFlow((s) => s.full);
  const selection = useFlow((s) => s.selection);
  if (!full || !selection) return null;
  const node = selection.kind === 'node' ? full.nodes.find((n) => n.id === selection.id) : undefined;
  const edge = selection.kind === 'edge' ? full.edges.find((e) => e.id === selection.id) : undefined;
  if (!node && !edge) return null;
  return (
    <aside className="flow-panel" aria-label={node ? 'Node details' : 'Relationship details'} data-testid="flow-panel">
      {node ? <NodePanel node={node} canEdit={canEdit} onAddRelationship={onAddRelationship} /> : <EdgePanel edge={edge!} canEdit={canEdit} />}
    </aside>
  );
}

function PanelHead({ title, badge }: { title: string; badge: React.ReactNode }) {
  return (
    <div className="flow-panel-head">
      <div className="flow-panel-title">
        {badge}
        <h2>{title}</h2>
      </div>
      <IconButton label="Close panel" size="sm" onClick={() => select(null)}>
        <X size={16} />
      </IconButton>
    </div>
  );
}

function descendants(nodes: FlowNode[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes) if (n.parentId && out.has(n.parentId) && !out.has(n.id)) (out.add(n.id), (grew = true));
  }
  return out;
}

function NodePanel({ node, canEdit, onAddRelationship }: { node: FlowNode; canEdit: boolean; onAddRelationship: (sourceId?: string) => void }) {
  const full = useFlow((s) => s.full)!;
  const Icon = NODE_ICON[node.type];
  const off = descendants(full.nodes, node.id);
  const parents = full.nodes.filter((n) => !off.has(n.id));
  const incoming = full.edges.filter((e) => e.targetId === node.id);
  const outgoing = full.edges.filter((e) => e.sourceId === node.id);
  const nameOf = (id: string) => full.nodes.find((n) => n.id === id)?.name ?? '?';
  const set = (patch: Parameters<typeof updateNode>[1]) => void updateNode(node.id, patch);
  return (
    <>
      <PanelHead
        title={node.name}
        badge={
          <span className="flow-panel-icon" style={{ background: NODE_COLOR[node.type] }}>
            <Icon size={16} />
          </span>
        }
      />
      <div className="flow-panel-body">
        <TextField label="Name" value={node.name} disabled={!canEdit} onCommit={(v) => v.trim() && set({ name: v.trim() })} />
        <AreaField label="Description" value={node.description} disabled={!canEdit} onCommit={(v) => set({ description: v })} />
        <div className="flow-two">
          <SelectField<FlowNodeType>
            label="Type"
            value={node.type}
            options={nodeTypeOptions}
            disabled={!canEdit}
            onCommit={(t) => set(t === 'custom' ? { type: t, customType: node.customType ?? 'Custom' } : { type: t, customType: null })}
          />
          <SelectField<FlowStatus> label="Status" value={node.status} options={statusOptions} disabled={!canEdit} onCommit={(s) => set({ status: s })} />
        </div>
        {node.type === 'custom' && (
          <TextField label="Custom type" value={node.customType ?? ''} disabled={!canEdit} onCommit={(v) => v.trim() && set({ customType: v.trim() })} />
        )}
        <SelectField<string>
          label="Parent"
          value={node.parentId ?? ''}
          options={[{ value: '', label: 'None' }, ...parents.map((p) => ({ value: p.id, label: p.name }))]}
          disabled={!canEdit}
          onCommit={(v) => set({ parentId: v || null })}
        />
        <LinksField value={node.links} disabled={!canEdit} onCommit={(links) => set({ links })} />
        <MetadataField value={node.metadata} disabled={!canEdit} onCommit={(metadata) => set({ metadata })} />

        <div className="field">
          <div className="flow-rel-head">
            <span className="field-label">Relationships</span>
            {canEdit && (
              <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => onAddRelationship(node.id)}>
                Add
              </Button>
            )}
          </div>
          {!incoming.length && !outgoing.length && <p className="flow-muted">No relationships yet.</p>}
          {outgoing.map((e) => (
            <button key={e.id} type="button" className="flow-rel-row" onClick={() => select({ kind: 'edge', id: e.id })}>
              <i style={{ background: EDGE_COLOR[e.type] }} />
              <span className="flow-rel-type">{e.label || edgeTypeName(e.type, e.customType)}</span>
              <ArrowRight size={13} />
              <span className="flow-rel-peer">{nameOf(e.targetId)}</span>
            </button>
          ))}
          {incoming.map((e) => (
            <button key={e.id} type="button" className="flow-rel-row is-in" onClick={() => select({ kind: 'edge', id: e.id })}>
              <i style={{ background: EDGE_COLOR[e.type] }} />
              <span className="flow-rel-type">{e.label || edgeTypeName(e.type, e.customType)}</span>
              <ArrowLeft size={13} />
              <span className="flow-rel-peer">{nameOf(e.sourceId)}</span>
            </button>
          ))}
        </div>
        {canEdit && (
          <div className="flow-panel-foot">
            <Button
              variant="danger"
              icon={<Trash2 size={15} />}
              onClick={async () => {
                const n = incoming.length + outgoing.length;
                const ok = await confirmDialog({
                  title: `Delete “${node.name}”?`,
                  message: n ? `Its ${n} relationship${n === 1 ? '' : 's'} will be deleted too.` : undefined,
                  confirmLabel: 'Delete',
                  danger: true,
                });
                if (ok) void removeNode(node.id);
              }}
            >
              Delete node
            </Button>
          </div>
        )}
        <p className="flow-muted flow-stamp">
          <Badge>{nodeTypeName(node.type, node.customType)}</Badge> Updated {new Date(node.updatedAt).toLocaleString()}
        </p>
      </div>
    </>
  );
}

function EdgePanel({ edge, canEdit }: { edge: FlowEdge; canEdit: boolean }) {
  const full = useFlow((s) => s.full)!;
  const src = full.nodes.find((n) => n.id === edge.sourceId);
  const dst = full.nodes.find((n) => n.id === edge.targetId);
  const set = (patch: Parameters<typeof updateEdge>[1]) => void updateEdge(edge.id, patch);
  return (
    <>
      <PanelHead title={edge.label || edgeTypeName(edge.type, edge.customType)} badge={<span className="flow-panel-dot" style={{ background: EDGE_COLOR[edge.type] }} />} />
      <div className="flow-panel-body">
        <div className="flow-edge-ends">
          <button type="button" className="flow-rel-row" onClick={() => src && select({ kind: 'node', id: src.id })}>
            {src?.name ?? '?'}
          </button>
          <ArrowRight size={15} />
          <button type="button" className="flow-rel-row" onClick={() => dst && select({ kind: 'node', id: dst.id })}>
            {dst?.name ?? '?'}
          </button>
        </div>
        <div className="flow-two">
          <SelectField<FlowEdgeType>
            label="Type"
            value={edge.type}
            options={edgeTypeOptions}
            disabled={!canEdit}
            onCommit={(t) => set(t === 'custom' ? { type: t, customType: edge.customType ?? 'Custom' } : { type: t, customType: null })}
          />
          <SelectField<FlowStatus> label="Status" value={edge.status} options={statusOptions} disabled={!canEdit} onCommit={(s) => set({ status: s })} />
        </div>
        {edge.type === 'custom' && (
          <TextField label="Custom type" value={edge.customType ?? ''} disabled={!canEdit} onCommit={(v) => v.trim() && set({ customType: v.trim() })} />
        )}
        {canEdit && (
          <Button size="sm" variant="ghost" icon={<ArrowLeftRight size={14} />} onClick={() => void reverseEdge(edge.id)}>
            Reverse direction
          </Button>
        )}
        <TextField label="Label" value={edge.label} disabled={!canEdit} placeholder={edgeTypeName(edge.type, edge.customType)} onCommit={(v) => set({ label: v })} />
        <AreaField label="Description" value={edge.description} disabled={!canEdit} onCommit={(v) => set({ description: v })} />
        <MetadataField value={edge.metadata} disabled={!canEdit} onCommit={(metadata) => set({ metadata })} />
        {canEdit && (
          <div className="flow-panel-foot">
            <Button
              variant="danger"
              icon={<Trash2 size={15} />}
              onClick={async () => {
                if (await confirmDialog({ title: 'Delete this relationship?', confirmLabel: 'Delete', danger: true })) void removeEdge(edge.id);
              }}
            >
              Delete relationship
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
