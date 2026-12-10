// The task views' manual order ("Manual" sort): rows are dragged up and down by their grip (or moved with Alt+↑/↓ and
// the grip's Move up / Move down), and the view keeps that order.
//
// Where an order lives:
//   - a saved view: in its query (task_views.query.order, top-level task ids), saved on the server the moment a row is
//     dropped, so it follows the view to every device and, for a shared view, to everyone;
//     a shared view the user may not change keeps the user's order on this device instead;
//   - a built-in view (Today, Upcoming, My Tasks, All tasks, Team): on this device, per workspace and view, with
//     whether Manual is the view's sort (it opens sorted Manual until another sort is picked).
// Inside each group the rows follow the order; tasks not in it (new ones) come after, in the group's usual order.
// The pure helpers are in ./manualOrderCore.ts (no store or platform imports, so unit tests load them).
import { create } from 'zustand';
import { platform } from '../../platform/index.ts';

export { MAX_ORDER, applyOrder, nextOrder, orderKey, orderOf } from './manualOrderCore.ts';
import { MAX_ORDER } from './manualOrderCore.ts';

// ── On this device ──────────────────────────────────────────────────────────────────────────────────────────────────

interface Entry {
  ids: string[];
  /** A built-in view opens sorted Manual. */
  on?: boolean;
}

const KEY = 'notivelo.tasks.manualOrder';

function read(): Record<string, Entry> {
  try {
    const raw = JSON.parse(platform.kv.get(KEY) ?? '{}') as Record<string, unknown>;
    const out: Record<string, Entry> = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      const e = v as Partial<Entry> | null;
      if (e && Array.isArray(e.ids)) out[k] = { ids: e.ids.filter((x): x is string => typeof x === 'string').slice(0, MAX_ORDER), on: e.on === true };
    }
    return out;
  } catch {
    return {};
  }
}

function write(all: Record<string, Entry>) {
  try {
    platform.kv.set(KEY, JSON.stringify(all));
  } catch {
    /* storage full or off: the order holds for this visit */
  }
}

interface ManualState {
  /** Kept on this device. */
  device: Record<string, Entry>;
  /** Shown while a saved view's new order is on its way to the server. */
  pending: Record<string, string[]>;
}

export const useManualOrder = create<ManualState>(() => ({ device: typeof window === 'undefined' ? {} : read(), pending: {} }));

export const manualOrder = {
  /** Does this built-in view open sorted Manual? */
  isOn: (key: string) => !!useManualOrder.getState().device[key]?.on,
  setOn(key: string, on: boolean) {
    const s = useManualOrder.getState();
    const e = s.device[key];
    if (!!e?.on === on || (!e && !on)) return;
    const device = { ...s.device, [key]: { ids: e?.ids ?? [], on } };
    useManualOrder.setState({ device });
    write(device);
  },
  /** Keep an order on this device (a built-in view's, or a saved view's the user may not change). */
  keep(key: string, ids: string[], on?: boolean) {
    const s = useManualOrder.getState();
    const device = { ...s.device, [key]: { ids: ids.slice(0, MAX_ORDER), on: on ?? s.device[key]?.on } };
    useManualOrder.setState({ device });
    write(device);
  },
  /** Drop what this device kept (the saved view has the order now). */
  forget(key: string) {
    const s = useManualOrder.getState();
    if (!s.device[key]) return;
    const device = { ...s.device };
    delete device[key];
    useManualOrder.setState({ device });
    write(device);
  },
  pending(key: string, ids: string[] | null) {
    useManualOrder.setState((s) => {
      const pending = { ...s.pending };
      if (ids) pending[key] = ids;
      else delete pending[key];
      return { pending };
    });
  },
};
