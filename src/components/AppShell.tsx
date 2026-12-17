import { useEffect } from 'react';
import { Navigate, Outlet, useLocation, useParams } from 'react-router-dom';
import { errorToast, selectWorkspace, toast, ui, useStore } from '../store.ts';
import { useShortcutListener } from '../hooks/useShortcuts.ts';
import { useShellCommands } from './shell/commands.tsx';
import { DialogHost } from './shell/dialogs.tsx';
import { NewNotebookHost } from './shell/NewNotebookDialog.tsx';
import { MoveNotebookHost } from './shell/MoveNotebookDialog.tsx';
import { FeedbackHost } from './shell/FeedbackDialog.tsx';
import { syncThemePref } from '../store/ui.ts';
import { MobileTabBar, MobileTopBar, useDrawerSwipe } from './shell/MobileChrome.tsx';
import { Sidebar } from './Sidebar.tsx';
import { Rail } from './shell/Rail.tsx';
import { viewOf } from './shell/navState.ts';
import { useF6Regions } from './shell/useF6Regions.ts';
import { TaskDetail } from './TaskDetail.tsx';
import { QuickAdd } from './QuickAdd.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { OfflineBanner, ShortcutsHelp } from './Overlays.tsx';
import { TaskPlaceDialogHost } from './TaskPlaceDialog.tsx';
import { useIsMobile } from './ui.tsx';
import { platform } from '../platform/index.ts';
import { AppRibbon } from './shell/SectionRibbons.tsx';
import { loadUnifiedTree, useUnified } from '../store/unified.ts';
import { sidebar } from './shell/sidebarState.ts';
import { useShared } from './sharing/sharedPages.ts';
import { moduleOfPath } from '../modules/registry.ts';

/** True while a modal-like overlay is open; plain shortcuts pause then. */
const overlayOpen = () => {
  const s = useStore.getState();
  return s.paletteOpen || !!s.quickAdd || !!s.taskDetailId || s.shortcutsOpen;
};

/**
 * Layout for everything inside a workspace. With unified workspaces `:wsId` is the workspace of what is open (a
 * notebook or page of another workspace simply opens under its own route; there is no switching).
 */
export function AppShell() {
  const { wsId } = useParams() as { wsId: string };
  const workspaces = useStore((s) => s.workspaces);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const isMobile = useIsMobile();
  const location = useLocation();
  const valid = workspaces.some((w) => w.id === wsId);

  useEffect(() => {
    if (valid) selectWorkspace(wsId).catch(errorToast);
  }, [wsId, valid]);

  useUnifiedTree();
  useShellCommands(wsId);
  useEffect(syncThemePref, []); // the shell's storage is ready now (see store/ui.ts)
  useShortcutListener(overlayOpen);
  useReminders();
  useDrawerSwipe(isMobile);
  useF6Regions();

  if (!valid) return <Navigate to="/" replace />;
  // Fade between screens (tasks, notes, settings), not between pages of the same kind.
  const routeKey = location.pathname.split('/')[3] ?? '';
  // A suite module (Files, Docs, …) takes the whole area right of the rail on desktop and tablet: no ribbon and no
  // Notes/Tasks panel (they come back as they were from the rail). Phones keep their drawer and tab bar.
  const openModule = isMobile ? null : moduleOfPath(location.pathname);

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'} ${isMobile ? 'is-mobile' : ''} ${openModule ? 'module-open' : ''}`}>
      <OfflineBanner />
      {/* Desktop and tablet: the ribbon across the whole window, above the rail, panels and note (OneNote). Phones use the floating toolbar. */}
      {!isMobile && !openModule && <AppRibbon wsId={wsId} pathname={location.pathname} />}
      <div className="app-body">
        {isMobile && sidebarOpen && <div className="drawer-backdrop" onClick={() => ui.setSidebar(false)} />}
        {!isMobile && <Rail wsId={wsId} view={viewOf(location.pathname)} />}
        {!openModule && <Sidebar />}
        <main className="main" tabIndex={-1}>
          {isMobile && <MobileTopBar />}
          <div className="route" key={routeKey}>
            <Outlet />
          </div>
        </main>
      </div>
      {isMobile && <MobileTabBar wsId={wsId} />}
      <TaskDetail />
      <TaskPlaceDialogHost />
      <QuickAdd />
      <CommandPalette />
      <ShortcutsHelp />
      <DialogHost />
      <NewNotebookHost />
      <MoveNotebookHost />
      <FeedbackHost />
    </div>
  );
}

/**
 * Unified workspaces: load GET /tree (every notebook in every workspace) for the notebook dropdown, cross-workspace
 * favourites and recents; live events keep it current (src/store/events.ts). Favourites and recent pages that are
 * gone from it (deleted, access removed, left the workspace) are dropped.
 */
function useUnifiedTree() {
  const userId = useStore((s) => s.user?.id);
  const tree = useUnified((s) => s.tree);
  const shared = useShared((s) => (s.loaded ? s.pages : null));
  useEffect(() => {
    if (userId) void loadUnifiedTree().catch(() => {});
  }, [userId]);
  useEffect(() => {
    if (!tree || !shared) return;
    sidebar.prune(new Set([...tree.pages.map((p) => p.id), ...shared.map((p) => p.id)]));
  }, [tree, shared]);
}

/**
 * Client-side reminders: fires a notification (or in-app toast) when a
 * reminder time passes while the app is open. Server push is a future step.
 */
function useReminders() {
  useEffect(() => {
    const KEY = 'noteapp.firedReminders';
    const check = () => {
      const { tasks, user } = useStore.getState();
      if (!user) return;
      let fired: Record<string, string> = {};
      try {
        fired = JSON.parse(platform.kv.get(KEY) ?? '{}');
      } catch {
        /* ignore */
      }
      const now = Date.now();
      for (const t of Object.values(tasks)) {
        if (t.status !== 'open' || !t.reminderAt) continue;
        if (t.assigneeId ? t.assigneeId !== user.id : t.createdBy !== user.id) continue;
        const at = Date.parse(t.reminderAt);
        // Only fire reminders that came due in the last hour, once each.
        if (at > now || now - at > 3600_000 || fired[t.id] === t.reminderAt) continue;
        fired[t.id] = t.reminderAt;
        if (platform.notifications.permission() === 'granted' && platform.isHidden()) {
          platform.notifications.show('Reminder', { body: t.title, tag: t.id, onClick: () => ui.openTask(t.id) });
        } else {
          toast(`⏰ ${t.title}`, { action: { label: 'Open', run: () => ui.openTask(t.id) } });
        }
      }
      platform.kv.set(KEY, JSON.stringify(fired));
    };
    const iv = setInterval(check, 30_000);
    check();
    return () => clearInterval(iv);
  }, []);
}
