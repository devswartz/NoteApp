// The pencil next to a graph's title: edit its name and description.
import { useEffect, useId, useState } from 'react';
import { Button, Dialog, Input } from '../components/ui.tsx';
import type { FlowGraph } from '../../shared/flow.ts';
import { editGraph } from './store.ts';

const MAX_DESCRIPTION = 5_000;

export function GraphEditDialog({ open, graph, onClose }: { open: boolean; graph: FlowGraph; onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const id = useId();
  useEffect(() => {
    if (!open) return;
    setName(graph.name);
    setDescription(graph.description);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const ok = !!name.trim();
  const submit = () => {
    if (!ok) return;
    const patch: { name?: string; description?: string } = {};
    if (name.trim() !== graph.name) patch.name = name.trim();
    if (description.trim() !== graph.description) patch.description = description.trim();
    if (patch.name !== undefined || patch.description !== undefined) void editGraph(graph, patch);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Edit graph"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!ok} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="flow-dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <div className="field">
          <label className="field-label" htmlFor={id}>
            Description
          </label>
          <textarea
            id={id}
            className="input flow-area"
            rows={5}
            maxLength={MAX_DESCRIPTION}
            value={description}
            placeholder="What this graph maps"
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </form>
    </Dialog>
  );
}
