// Request access to a notebook (server/routes/accessRequests.ts, migration 033): my own requests (to show
// "Requested" instead of "Request access"), and the calls the request screen uses. Only on servers whose
// /api/health lists 'access-requests'.
import { create } from 'zustand';
import { del, get, post, put, unifiedApi } from '../api.ts';
import type { AccessRequest, GrantRole } from '../../shared/types.ts';
import { setWorkspaceOrderSaver } from './workspaceOrder.ts';

interface State {
  /** null: not known yet. */
  supported: boolean | null;
  /** My requests, newest first. */
  outgoing: AccessRequest[];
  loaded: boolean;
}

export const useAccessRequests = create<State>(() => ({ supported: null, outgoing: [], loaded: false }));
const set = useAccessRequests.setState;

let detecting: Promise<boolean> | null = null;
/** Does the server take access requests (and keep the workspace order)? Asked once per session. */
export function detectAccessRequests(): Promise<boolean> {
  const known = useAccessRequests.getState().supported;
  if (known !== null) return Promise.resolve(known);
  detecting ??= unifiedApi
    .health()
    .then((h) => {
      const f = h.features ?? [];
      // The same release keeps the workspace order with the account: save it there too (src/store/workspaceOrder.ts).
      if (f.includes('workspace-order')) setWorkspaceOrderSaver((order) => put('/me/workspace-order', { order }));
      return f.includes('access-requests');
    })
    .catch(() => false)
    .then((yes) => {
      set({ supported: yes });
      return yes;
    })
    .finally(() => (detecting = null));
  return detecting;
}

export async function loadMyRequests() {
  if (!(await detectAccessRequests())) return;
  const r = await get<{ incoming: AccessRequest[]; outgoing: AccessRequest[] }>('/access-requests');
  set({ outgoing: r.outgoing, loaded: true });
}

/** My pending request for a notebook, if any. */
export const pendingFor = (notebookId: string | null | undefined, list = useAccessRequests.getState().outgoing) =>
  notebookId ? list.find((r) => r.notebookId === notebookId && r.status === 'pending') : undefined;

export async function requestAccess(target: { notebookId?: string; pageId?: string }, o: { role?: GrantRole | null; message?: string } = {}) {
  const r = await post<AccessRequest>('/access-requests', { ...target, role: o.role ?? undefined, message: o.message ?? '' });
  set((s) => ({ outgoing: [r, ...s.outgoing.filter((x) => x.id !== r.id)] }));
  return r;
}

export async function withdrawRequest(id: string) {
  await del(`/access-requests/${id}`);
  set((s) => ({ outgoing: s.outgoing.map((x) => (x.id === id ? { ...x, status: 'cancelled' as const } : x)) }));
}

export const getRequest = (id: string) => get<AccessRequest>(`/access-requests/${id}`);
export const approveRequest = (id: string, role: GrantRole) => post<AccessRequest>(`/access-requests/${id}/approve`, { role });
export const declineRequest = (id: string) => post<AccessRequest>(`/access-requests/${id}/decline`);

/** A request was settled (live event): refresh my list, and tell an open request screen. */
export function accessRequestEvent(id: string) {
  if (useAccessRequests.getState().loaded) void loadMyRequests().catch(() => {});
  window.dispatchEvent(new CustomEvent('noteapp:access-request', { detail: id }));
}

export function resetAccessRequests() {
  set({ supported: null, outgoing: [], loaded: false });
}
