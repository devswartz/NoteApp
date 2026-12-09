// Notivelo Flow REST API (docs/flow/DESIGN.md §2). Thin: every handler calls server/flow/service.ts, the same
// functions the AI connector's flow_* tools use, so validation, permissions and live events are identical.
// Reads need viewer, writes member (checked in the service). camelCase bodies, like the rest of /api.
import { Router, type Request, type Response } from 'express';
import { h, param } from '../http.ts';
import * as flow from '../flow/service.ts';

export const flowRoutes = Router();

const uid = (req: Request) => req.user.id;
const noContent = (res: Response) => {
  res.status(204).end();
};
const q = (req: Request, name: string): string | undefined => {
  const v = req.query[name];
  return typeof v === 'string' && v !== '' ? v : undefined;
};

// ── Graphs ──
flowRoutes.get('/workspaces/:id/flow/graphs', h((req) => flow.listGraphs(uid(req), param(req, 'id'))));
flowRoutes.post('/workspaces/:id/flow/graphs', h((req) => flow.createGraph(uid(req), param(req, 'id'), req.body)));
flowRoutes.get('/workspaces/:id/flow/search', h((req) =>
  flow.search(uid(req), {
    workspaceId: param(req, 'id'),
    q: q(req, 'q'),
    graphId: q(req, 'graphId'),
    type: q(req, 'type'),
    status: q(req, 'status'),
    limit: q(req, 'limit'),
    offset: q(req, 'offset'),
  }),
));
flowRoutes.get('/flow/graphs/:gid', h((req) => flow.getGraph(uid(req), param(req, 'gid'))));
flowRoutes.get('/flow/graphs/:gid/version', h((req) => flow.getGraphVersion(uid(req), param(req, 'gid'))));
flowRoutes.patch('/flow/graphs/:gid', h((req) => flow.updateGraph(uid(req), param(req, 'gid'), req.body)));
flowRoutes.delete('/flow/graphs/:gid', h(async (req, res) => {
  await flow.deleteGraph(uid(req), param(req, 'gid'), req.body?.expectedVersion);
  noContent(res);
}));

// ── Nodes ──
flowRoutes.post('/flow/graphs/:gid/nodes', h((req) => flow.createNode(uid(req), param(req, 'gid'), req.body, req.body?.expectedVersion)));
flowRoutes.patch('/flow/nodes/:nid', h((req) => flow.updateNode(uid(req), param(req, 'nid'), req.body, req.body?.expectedVersion)));
flowRoutes.delete('/flow/nodes/:nid', h(async (req, res) => {
  await flow.deleteNode(uid(req), param(req, 'nid'), req.body?.expectedVersion);
  noContent(res);
}));
flowRoutes.get('/flow/nodes/:nid/relationships', h((req) => flow.relationships(uid(req), param(req, 'nid'), (q(req, 'direction') ?? 'both') as 'in' | 'out' | 'both')));
flowRoutes.get('/flow/nodes/:nid/traverse', h((req) =>
  flow.traverse(uid(req), param(req, 'nid'), {
    direction: q(req, 'direction'),
    depth: q(req, 'depth'),
    edgeTypes: q(req, 'edgeTypes')?.split(',').map((s) => s.trim()).filter(Boolean),
  }),
));

// ── Edges ──
flowRoutes.post('/flow/graphs/:gid/edges', h((req) => flow.createEdge(uid(req), param(req, 'gid'), req.body, req.body?.expectedVersion)));
flowRoutes.patch('/flow/edges/:eid', h((req) => flow.updateEdge(uid(req), param(req, 'eid'), req.body, req.body?.expectedVersion)));
flowRoutes.delete('/flow/edges/:eid', h(async (req, res) => {
  await flow.deleteEdge(uid(req), param(req, 'eid'), req.body?.expectedVersion);
  noContent(res);
}));

// ── Layout, arrange and batch ──
flowRoutes.put('/flow/graphs/:gid/layout', h((req) => flow.saveLayout(uid(req), param(req, 'gid'), req.body)));
// Arrange (layout only): the same function as the flow_arrange tool.
flowRoutes.put('/flow/graphs/:gid/arrange', h((req) => flow.arrange(uid(req), param(req, 'gid'), req.body)));
flowRoutes.post('/flow/graphs/:gid/batch', h(async (req, res) => {
  try {
    return await flow.batch(uid(req), param(req, 'gid'), req.body?.ops, req.body?.expectedVersion);
  } catch (e) {
    // { error, code, opIndex }: which op failed (everything was rolled back).
    if (e instanceof flow.FlowBatchError) return void res.status(e.status).json({ error: e.message, code: e.code, opIndex: e.opIndex });
    throw e;
  }
}));

// ── History (server/flow/history.ts): viewers see it, members restore. A restore is a new revision. ──
flowRoutes.get('/flow/graphs/:gid/history', h((req) => flow.getHistory(uid(req), param(req, 'gid'), { limit: q(req, 'limit') })));
flowRoutes.post('/flow/graphs/:gid/history/:rid/restore', h((req) => flow.restoreRevision(uid(req), param(req, 'gid'), param(req, 'rid'))));
// expectedRevisionId: the revision the client showed as the one to undo/redo (409 history_changed if it moved on).
flowRoutes.post('/flow/graphs/:gid/undo', h((req) => flow.undo(uid(req), param(req, 'gid'), req.body?.expectedRevisionId)));
flowRoutes.post('/flow/graphs/:gid/redo', h((req) => flow.redo(uid(req), param(req, 'gid'), req.body?.expectedRevisionId)));
