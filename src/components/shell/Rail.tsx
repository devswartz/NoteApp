// The left rail: the two views (Notes, Tasks; Calendar is shown inside Tasks) at the top, and directly under them the
// suite modules the server has (Docs, Sheets, Slides, Files; modules/ModuleNav.tsx) in the same style; the sidebar
// toggle, search, notifications and the user menu at the bottom. Unified workspaces
// have no workspace switching (notebooks of every workspace are in the notebook
// dropdown, workspaces are managed in Settings → Workspaces); the old workspace
// switcher stays only for servers without them (unified !== true).
// Each view button reopens the last place visited in that view (navState.ts).
import { useLocation, useNavigate } from 'react-router-dom';
import { Activity, BookOpen, Building2, ChevronDown, Contrast, Download, Keyboard, ListChecks, LogOut, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun, Trash2 } from 'lucide-react';
import { useUnified } from '../../store/unified.ts';
import { post } from '../../api.ts';
import { errorToast, loadWorkspaces, signOut, ui, useStore } from '../../store.ts';
import { platform } from '../../platform/index.ts';
import { setThemePref, useTheme, type ThemePref } from '../../store/ui.ts';
import { Avatar, Dropdown, MenuItem, MenuLabel, MenuSeparator, MOD } from '../ui.tsx';
import { NotificationBell } from '../sharing/NotificationBell.tsx';
import { workspaceDialog } from './dialogs.tsx';
import { WorkspaceIcon } from '../WorkspaceIcon.tsx';
import { viewTarget } from './navState.ts';
import { useModuleLinks } from '../../modules/ModuleNav.tsx';
import { moduleOfPath } from '../../modules/registry.ts';
import { useModuleAvailable } from '../../modules/useModules.ts';
import { workspaceTarget } from '../../modules/workspaces.ts';
import type { RailView } from './sidebarState.ts';

const VIEWS: { id: RailView; label: string; icon: typeof BookOpen }[] = [
  { id: 'notes', label: 'Notes', icon: BookOpen },
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
];

export function Rail({ wsId, view }: { wsId: string; view: RailView | null }) {
  const navigate = useNavigate();
  const open = useStore((s) => s.sidebarOpen);
  const unified = useUnified((s) => s.unified);
  const modules = useModuleLinks(wsId);
  return (
    <nav className="rail" aria-label="Views" onKeyDown={railKeys}>
      <div className="rail-views">
        {VIEWS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`rail-btn ${view === id ? 'is-active' : ''}`}
            aria-current={view === id ? 'page' : undefined}
            data-view={id}
            onClick={() => {
              navigate(viewTarget(wsId, id));
              if (!useStore.getState().sidebarOpen) ui.setSidebar(true);
            }}
          >
            <Icon size={20} />
            <span className="rail-label">{label}</span>
          </button>
        ))}
        {modules.map(({ id, title, Icon, to, active }) => (
          <button
            key={id}
            type="button"
            className={`rail-btn rail-module ${active ? 'is-active' : ''}`}
            aria-current={active ? 'page' : undefined}
            data-module={id}
            onClick={() => navigate(to)}
          >
            <Icon size={20} />
            <span className="rail-label">{title}</span>
          </button>
        ))}
      </div>
      <div className="rail-foot">
        <button
          type="button"
          className="rail-btn rail-icon"
          aria-label={open ? 'Hide sidebar' : 'Show sidebar'}
          title={`${open ? 'Hide' : 'Show'} sidebar (${MOD}\)`}
          aria-expanded={open}
          onClick={ui.toggleSidebar}
        >
          {open ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}
        </button>
        <button type="button" className="rail-btn rail-icon" aria-label="Search" title={`Search (${MOD}K)`} onClick={ui.openPalette}>
          <Search size={19} />
        </button>
        <div className="rail-bell">
          <NotificationBell size={19} />
        </div>
        {unified !== true && <WorkspaceSwitcher compact />}
        <UserMenu wsId={wsId} />
      </div>
    </nav>
  );
}

/** Up/Down move between the rail's buttons. */
function railKeys(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button')];
  const i = items.indexOf(e.target as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
}

export function WorkspaceSwitcher({ compact }: { compact?: boolean }) {
  const workspaces = useStore((s) => s.workspaces);
  const wsId = useStore((s) => s.wsId);
  const current = workspaces.find((w) => w.id === wsId);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // A suite module open: the switch keeps it where the target workspace has it (modules/workspaces.ts).
  const openModule = moduleOfPath(pathname);
  const available = useModuleAvailable(openModule ?? '');
  return (
    <Dropdown
      buttonClass={compact ? 'rail-btn rail-icon ws-switch ws-switch-compact' : 'ws-switch'}
      title="Switch workspace"
      placement={compact ? 'right-end' : undefined}
      trigger={
        compact ? (
          <>
            <WorkspaceIcon ws={current} size={28} />
            <span className="sr-only">{current?.name}</span>
          </>
        ) : (
          <>
            <WorkspaceIcon ws={current} size={24} />
            <span className="truncate">{current?.name ?? 'Workspace'}</span>
            <ChevronDown size={14} className="muted" />
          </>
        )
      }
    >
      {(close) => (
        <div className="menu" role="menu" style={{ minWidth: 240 }}>
          {workspaces.map((w) => (
            <MenuItem key={w.id} icon={<WorkspaceIcon ws={w} size={18} />} checked={w.id === wsId} hint={w.role} onSelect={() => navigate(workspaceTarget(w, openModule, available, w.id).to)}>
              {w.name}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem
            icon={<Plus size={15} />}
            onSelect={async () => {
              close();
              const draft = await workspaceDialog({ title: 'New team workspace', confirmLabel: 'Create' });
              if (!draft) return;
              try {
                const { id } = await post<{ id: string }>('/workspaces', draft);
                await loadWorkspaces();
                navigate(`/w/${id}`);
              } catch (e) {
                errorToast(e);
              }
            }}
          >
            New workspace
          </MenuItem>
          <MenuItem icon={<Settings size={15} />} onSelect={() => navigate(`/w/${wsId}/settings?scope=workspace`)}>
            Workspace settings
          </MenuItem>
          <MenuItem icon={<Activity size={15} />} onSelect={() => navigate(`/w/${wsId}/activity`)}>
            Activity
          </MenuItem>
          <MenuItem icon={<Trash2 size={15} />} onSelect={() => navigate(`/w/${wsId}/trash`)}>
            Trash
          </MenuItem>
        </div>
      )}
    </Dropdown>
  );
}

const THEMES: { id: ThemePref; label: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'hybrid', label: 'Hybrid', icon: Contrast },
  { id: 'system', label: 'System', icon: Monitor },
];

/** Light / Dark / Hybrid / System, as a row of toggle buttons (reused in the phone drawer). */
export function ThemeToggle() {
  const pref = useTheme((s) => s.pref);
  return (
    <div className="theme-toggle" role="group" aria-label="Theme">
      {THEMES.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" className={pref === id ? 'is-active' : ''} aria-pressed={pref === id} onClick={() => setThemePref(id)}>
          <Icon size={14} /> {label}
        </button>
      ))}
    </div>
  );
}

export function UserMenu({ wsId, full }: { wsId: string; full?: boolean }) {
  const user = useStore((s) => s.user!);
  const navigate = useNavigate();
  const unified = useUnified((s) => s.unified === true);
  return (
    <Dropdown
      buttonClass={full ? 'sb-item user-menu-btn' : 'rail-btn rail-icon'}
      title="Account and settings"
      placement={full ? 'top-start' : 'right-end'}
      trigger={
        <>
          <Avatar user={user} size={full ? 22 : 26} />
          {full && <span className="truncate">{user.name}</span>}
        </>
      }
    >
      <div className="menu" role="menu" style={{ minWidth: 248 }}>
        <div className="user-menu-head">
          <strong className="truncate">{user.name}</strong>
          <span className="muted small truncate">{user.email}</span>
        </div>
        <MenuSeparator />
        <MenuLabel>Theme</MenuLabel>
        <ThemeToggle />
        <MenuSeparator />
        <MenuItem icon={<Settings size={15} />} onSelect={() => navigate(`/w/${wsId}/settings?scope=personal`)}>
          Settings
        </MenuItem>
        {unified && (
          // Where the old workspace button's options live now (Settings → Workspaces: new, rename, members, Teams,
          // Activity, Trash, leave, delete).
          <MenuItem icon={<Building2 size={15} />} onSelect={() => navigate(workspacesSettings(wsId))}>
            Workspaces
          </MenuItem>
        )}
        <MenuItem icon={<Keyboard size={15} />} hint="?" onSelect={() => ui.setShortcuts(true)}>
          Keyboard shortcuts
        </MenuItem>
        {platform.kind === 'web' && (
          <MenuItem icon={<Download size={15} />} onSelect={() => navigate(`/w/${wsId}/settings?scope=personal&s=apps`)}>
            Get the apps
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem icon={<LogOut size={15} />} onSelect={() => void signOut().then((out) => out && navigate('/login'))}>
          Sign out
        </MenuItem>
      </div>
    </Dropdown>
  );
}

/** Settings → Workspaces (chunk B), opened on a workspace's page when given. */
export function workspacesSettings(wsId: string, open?: string) {
  return `/w/${wsId}/settings?scope=workspaces${open ? `&ws=${encodeURIComponent(open)}` : ''}`;
}
