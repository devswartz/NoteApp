// Barrel for the app store. The implementation is split by area in src/store/;
// import from here so call sites don't depend on that layout.
export { useStore, type State, type Toast, type QuickAddDefaults } from './store/state.ts';
export { toast, dismissToast, errorToast, errorMessage } from './store/toasts.ts';
export { bootstrap, signIn, signOut, sessionLost, markEmailUnverified, recheckEmailVerified } from './store/session.ts';
export { loadWorkspaces, selectWorkspace, loadTree, loadMembers, loadTags, loadTeams, memberById, canEditWorkspace } from './store/workspace.ts';
export { loadTasks, newTaskId, createTask, updateTask, toggleTask, deleteTask, setForeignTasks } from './store/tasks.ts';
export { ui } from './store/ui.ts';
export {
  useUnified,
  detectUnified,
  loadUnifiedTree,
  loadAllTasks,
  notebooksByWorkspace,
  setTaskWorkspaceFilter,
  rememberTaskWorkspace,
  newTaskWorkspace,
  newTaskAudience,
  setDefaultWorkspace,
  defaultWorkspaceId,
  workspaceOfNotebook,
  workspaceOfSection,
  workspaceOfPage,
  type UnifiedState,
  type WorkspaceGroup,
  type TaskAudienceChoice,
} from './store/unified.ts';
// D: tasks across workspaces (the dashboard's list, wherever a task lives).
export { useTasks, useTasksLoaded, useTask, useUnifiedTasks, useEnsureAllTasks, useSubtasks } from './store/tasks.ts';
