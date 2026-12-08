// Which tasks have upcoming reminders (yours), for the bell on task rows.
// Loaded once per workspace and refreshed when ReminderPicker changes something.
// Kept per workspace: a unified task list shows rows from several workspaces at once, and an index that held only
// one of them made the rows of each workspace reload it in turn, endlessly (thousands of requests a second).
import { create } from 'zustand';
import { notificationsApi } from './api.ts';

interface ReminderIndex {
  /** Workspace id → task id → the next reminder's time. A workspace is here once its index has loaded. */
  byWs: Record<string, Record<string, string>>;
}

export const useReminderIndex = create<ReminderIndex>(() => ({ byWs: {} }));

const loading = new Set<string>();

async function load(wsId: string) {
  if (loading.has(wsId)) return;
  loading.add(wsId);
  try {
    const next = await notificationsApi.reminderIndex(wsId);
    useReminderIndex.setState((s) => ({ byWs: { ...s.byWs, [wsId]: next } }));
  } catch {
    // Indicator only: show none rather than asking again for every row.
    useReminderIndex.setState((s) => ({ byWs: { ...s.byWs, [wsId]: s.byWs[wsId] ?? {} } }));
  } finally {
    loading.delete(wsId);
  }
}

/** Load a workspace's index unless it is loaded or loading (the first row of a workspace asks). */
export function ensureReminderIndex(wsId: string) {
  if (!useReminderIndex.getState().byWs[wsId]) void load(wsId);
}

/** Refresh after reminders change (only the workspaces already loaded). */
export function refreshReminderIndex() {
  for (const wsId of Object.keys(useReminderIndex.getState().byWs)) void load(wsId);
}
