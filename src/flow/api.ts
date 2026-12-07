// REST calls for Flow (server/routes/flow.ts). Everything is camelCase and typed by shared/flow.ts.
import { del, get, patch, post, api } from '../api.ts';
import type {
  FlowEdge,
  FlowEdgeInput,
  FlowGraph,
  FlowGraphFull,
  FlowGroup,
  FlowGroupPatch,
  FlowGroupsInput,
  FlowGroupsResult,
  FlowLayout,
  FlowNode,
  FlowNodeInput,
} from '../../shared/flow.ts';

export const listGraphs = (wsId: string) => get<FlowGraph[]>(`/workspaces/${wsId}/flow/graphs`);
export const createGraph = (wsId: string, body: { id?: string; name: string; description?: string }) =>
  post<FlowGraph>(`/workspaces/${wsId}/flow/graphs`, body);
export const getGraph = (gid: string) => get<FlowGraphFull>(`/flow/graphs/${gid}`);
export const patchGraph = (gid: string, body: { name?: string; description?: string }) => patch<FlowGraph>(`/flow/graphs/${gid}`, body);
export const deleteGraph = (gid: string) => del<void>(`/flow/graphs/${gid}`);

export const createNode = (gid: string, body: FlowNodeInput) => post<FlowNode>(`/flow/graphs/${gid}/nodes`, body);
export const patchNode = (id: string, body: Partial<FlowNodeInput>) => patch<FlowNode>(`/flow/nodes/${id}`, body);
export const deleteNode = (id: string) => del<void>(`/flow/nodes/${id}`);

export const createEdge = (gid: string, body: FlowEdgeInput) => post<FlowEdge>(`/flow/graphs/${gid}/edges`, body);
export const patchEdge = (id: string, body: Partial<FlowEdgeInput>) => patch<FlowEdge>(`/flow/edges/${id}`, body);
export const deleteEdge = (id: string) => del<void>(`/flow/edges/${id}`);

export const putLayout = (gid: string, positions: FlowLayout[]) =>
  api<{ layoutVersion: number }>(`/flow/graphs/${gid}/layout`, { method: 'PUT', json: { positions } });
export const putGroups = (gid: string, body: FlowGroupsInput) => api<FlowGroupsResult>(`/flow/graphs/${gid}/groups`, { method: 'PUT', json: body });
export const patchGroup = (id: string, body: FlowGroupPatch) => patch<FlowGroup>(`/flow/groups/${id}`, body);
export const removeLayout = (gid: string, remove: string[]) =>
  api<{ layoutVersion: number }>(`/flow/graphs/${gid}/layout`, { method: 'PUT', json: { positions: [], remove } });
