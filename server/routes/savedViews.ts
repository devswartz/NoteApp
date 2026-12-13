// Saved task views above workspaces: the account-wide API (feature "saved-views"; server/savedViews.ts,
// docs/rewrite/tasks-workspaces-calendar.md §2.2). The old per-workspace calls stay in server/routes/teams.ts.
//   GET    /saved-views       the caller's personal views and the shared views of every workspace they are in
//   POST   /saved-views       { id?, name, query, workspaces, presentation?, calendarMode?, position? } → a personal view
//   PATCH  /saved-views/:id   { name?, query?, workspaces?, presentation?, calendarMode?, position?, sharedWorkspaceId? }
//   DELETE /saved-views/:id
import { Router } from 'express';
import { h, param } from '../http.ts';
import { createSavedView, deleteSavedView, listSavedViews, updateSavedView } from '../savedViews.ts';

export const savedViewRoutes = Router();

const body = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

savedViewRoutes.get('/saved-views', h((req) => listSavedViews(req.user.id)));
savedViewRoutes.post('/saved-views', h((req) => createSavedView(req.user.id, body(req.body))));
savedViewRoutes.patch('/saved-views/:id', h((req) => updateSavedView(req.user.id, param(req, 'id'), body(req.body))));
savedViewRoutes.delete('/saved-views/:id', h((req) => deleteSavedView(req.user.id, param(req, 'id'))));
