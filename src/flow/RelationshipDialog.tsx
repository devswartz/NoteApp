// "Add relationship": pick two nodes and a type. (Dragging from one node's handle to another's does the same in one gesture.)
import { useEffect, useId, useState } from 'react';
import { Button, Dialog, Input } from '../components/ui.tsx';
import type { FlowEdgeType } from '../../shared/flow.ts';
import { EDGE_TYPES, EDGE_TYPE_LABEL } from './meta.ts';
import { addEdge, useFlow } from './store.ts';

export function RelationshipDialog({ open, sourceId, onClose }: { open: boolean; sourceId?: string; onClose: () => void }) {
  const nodes = useFlow((s) => s.full?.nodes ?? []);
  const [src, setSrc] = useState('');
  const [dst, setDst] = useState('');
  const [type, setType] = useState<FlowEdgeType>('depends_on');
  const [label, setLabel] = useState('');
  const ids = [useId(), useId(), useId()];
  useEffect(() => {
    if (!open) return;
    const first = sourceId ?? nodes[0]?.id ?? '';
    setSrc(first);
    setDst(nodes.find((n) => n.id !== first)?.id ?? first);
    setType('depends_on');
    setLabel('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceId]);
  const ok = !!src && !!dst;
  const submit = () => {
    if (!ok) return;
    void addEdge({ sourceId: src, targetId: dst, type, customType: type === 'custom' ? (label.trim() || 'Custom') : null, label: label.trim() });
    onClose();
  };
  const nodeOptions = nodes.map((n) => (
    <option key={n.id} value={n.id}>
      {n.name}
    </option>
  ));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add relationship"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!ok} onClick={submit}>
            Add relationship
          </Button>
        </>
      }
    >
      <div className="flow-dialog-form">
        <div className="field">
          <label className="field-label" htmlFor={ids[0]}>
            From
          </label>
          <select id={ids[0]} className="input" value={src} onChange={(e) => setSrc(e.target.value)}>
            {nodeOptions}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={ids[1]}>
            To
          </label>
          <select id={ids[1]} className="input" value={dst} onChange={(e) => setDst(e.target.value)}>
            {nodeOptions}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor={ids[2]}>
            Type
          </label>
          <select id={ids[2]} className="input" value={type} onChange={(e) => setType(e.target.value as FlowEdgeType)}>
            {EDGE_TYPES.map((t) => (
              <option key={t} value={t}>
                {EDGE_TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </div>
        <Input label="Label (optional)" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      </div>
    </Dialog>
  );
}
