// The user's own order of their workspaces (notebook dropdown groups, Settings → Workspaces, anywhere the
// workspaces are listed together). Kept per user on this device (platform.kv, key per user id). A server that
// sends `workspaceOrder` (GET /tree) wins: its order replaces the device's, so every device shows the same.
// Workspaces not in the saved order (new ones, joined later) keep the server's order after the ordered ones.
import { create } from 'zustand';
import { platform } from '../platform/index.ts';
import { useStore } from './state.ts';
import { moveToGap, sortWorkspaces } from '../lib/listOrder.ts';

export { moveToGap, sortWorkspaces };

const KEY = (userId: string) => `noteapp.wsOrder.${userId}`;

interface OrderState {
  userId: string | null;
  order: string[];
}

export const useWorkspaceOrder = create<OrderState>(() => ({ userId: null, order: [] }));

function readOrder(userId: string): string[] {
  try {
    const v = JSON.parse(platform.kv.get(KEY(userId)) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Load the device's saved order for this user (sign-in / app start). */
export function initWorkspaceOrder(userId: string | null | undefined) {
  if (!userId) return useWorkspaceOrder.setState({ userId: null, order: [] });
  if (useWorkspaceOrder.getState().userId === userId) return;
  useWorkspaceOrder.setState({ userId, order: readOrder(userId) });
}

/** The order the server keeps for the user, when it sends one (null/undefined: it doesn't; the device's stays). */
export function applyServerWorkspaceOrder(order: unknown) {
  if (!Array.isArray(order)) return;
  const ids = order.filter((x): x is string => typeof x === 'string');
  if (!ids.length) return; // never set on the account: the device's order stays
  const { userId, order: cur } = useWorkspaceOrder.getState();
  if (ids.length === cur.length && ids.every((id, i) => id === cur[i])) return;
  useWorkspaceOrder.setState({ order: ids });
  if (userId) platform.kv.set(KEY(userId), JSON.stringify(ids));
}

/**
 * After GET /tree: the account's order wins; when the account has none yet but this device has one, it is saved to
 * the account (once the server keeps it), so the first device's order carries over.
 */
export function syncWorkspaceOrder(serverOrder: unknown) {
  if (Array.isArray(serverOrder) && serverOrder.length) return applyServerWorkspaceOrder(serverOrder);
  const { order } = useWorkspaceOrder.getState();
  if (order.length && saveRemote) void saveRemote(order).catch(() => {});
}

/** Optional hook a newer server build plugs in to save the order on the account (set by the store). */
let saveRemote: ((ids: string[]) => Promise<unknown>) | null = null;
export function setWorkspaceOrderSaver(fn: typeof saveRemote) {
  saveRemote = fn;
}

/** Save a new order (all the ids as listed). */
export function setWorkspaceOrder(ids: string[]) {
  const { userId } = useWorkspaceOrder.getState();
  useWorkspaceOrder.setState({ order: ids });
  if (userId) platform.kv.set(KEY(userId), JSON.stringify(ids));
  if (saveRemote) void saveRemote(ids).catch(() => {});
}

/** Hook: `list` sorted by the user's order, re-rendering when the order changes. */
export function useSortedWorkspaces<T extends { id: string }>(list: readonly T[]): T[] {
  const order = useWorkspaceOrder((s) => s.order);
  return sortWorkspaces(list, order);
}

// Follow the signed-in user (sign-in, sign-out, another account).
if (typeof window !== 'undefined') {
  initWorkspaceOrder(useStore.getState().user?.id);
  useStore.subscribe((s) => initWorkspaceOrder(s.user?.id));
}
