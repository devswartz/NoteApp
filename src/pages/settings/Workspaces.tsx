// Settings → Workspaces (unified workspaces, phase 3 chunk B; docs/design/unified-workspaces-web-plan.md §3 B).
// There is no workspace switcher any more: everything the old bottom-left workspace button offered lives here
// (docs/design/unified-workspaces-old-button-map.md).
//
//   /w/<ws>/settings?scope=workspaces                         the list: every workspace, New workspace, default, leave
//   /w/<ws>/settings?scope=workspaces&ws=<id>&tab=<tab>       one workspace: People, Teams, Tags, Notebooks, General
//
// A workspace's page always lives under its own /w/<id>/ (AppShell then loads its members, tags and Teams, which the
// existing panels read), so a link to ?ws=<other> from another workspace's URL is redirected there.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Activity, ArrowDown, ArrowUp, BookOpen, ChevronLeft, ChevronRight, GripVertical, LogOut, MoreHorizontal, Plus, Settings as SettingsIcon, Tag, Trash2, Users, UsersRound } from 'lucide-react';
import { ApiError, del, patch, unifiedApi } from '../../api.ts';
import { errorToast, loadUnifiedTree, loadWorkspaces, setDefaultWorkspace, toast, useStore, useUnified } from '../../store.ts';
import { Button, Dropdown, EmptyState, Input, MenuItem, MenuSeparator, SkeletonList, Tabs, useIsMobile } from '../../components/ui.tsx';
import { confirmDialog, promptDialog } from '../../components/shell/dialogs.tsx';
import { MembersPanel, ROLE_HELP } from '../../components/sharing/MembersPanel.tsx';
import { TeamsPanel } from '../../components/TeamsSettings.tsx';
import { TagsEditor } from '../../components/TagsSettings.tsx';
import { ImportWorkspaceButton, WorkspaceData } from '../../components/WorkspaceData.tsx';
import { OneNoteImport, useOneNoteEnabled } from '../../components/OneNoteImport.tsx';
import { EvernoteImport } from '../../components/EvernoteImport.tsx';
import type { AdminNotebook, NotebookGrant, Role, Workspace } from '../../../shared/types.ts';
import { leaveWorkspace, newWorkspace, workspacesUrl, type WorkspaceTab } from './WorkspacesNav.tsx';
import { moveToGap, setWorkspaceOrder, useSortedWorkspaces } from '../../store/workspaceOrder.ts';
import { useListReorder } from '../../components/shell/useListReorder.tsx';
import { NotebookGlyph, WorkspaceIcon, WorkspaceIconPicker } from '../../components/WorkspaceIcon.tsx';
import { t } from '../../i18n/index.ts';
import './Workspaces.css';

const TABS: WorkspaceTab[] = ['people', 'teams', 'tags', 'notebooks', 'general'];

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', viewer: 'Viewer' };
const isAdminRole = (r?: Role) => r === 'owner' || r === 'admin';

function WsLogo({ ws, size = 'md' }: { ws: Pick<Workspace, 'icon' | 'iconColor'>; size?: 'md' | 'lg' }) {
  return <WorkspaceIcon ws={ws} size={size === 'lg' ? 44 : 30} className="wsx-logo" />;
}

function Card({ title, description, children, tone }: { title?: string; description?: ReactNode; children: ReactNode; tone?: 'danger' }) {
  return (
    <section className={`card ${tone === 'danger' ? 'danger-zone' : ''}`}>
      {title && <h3 className="card-title">{title}</h3>}
      {description && <p className="muted small card-desc">{description}</p>}
      {children}
    </section>
  );
}

/** Load /tree once for this screen (default workspace, notebook counts, notebooks to give on invite). */
function useTreeLoaded() {
  const unified = useUnified((s) => s.unified);
  const loaded = useUnified((s) => s.treeLoaded);
  useEffect(() => {
    if (unified !== false && !loaded) void loadUnifiedTree().catch(() => {});
  }, [unified, loaded]);
}

/** The default workspace's id as the list shows it (/tree's, else GET /workspaces' isDefault, else the first). */
function useDefaultWorkspaceId(): string | null {
  const fromTree = useUnified((s) => s.tree?.defaultWorkspaceId ?? null);
  const workspaces = useStore((s) => s.workspaces);
  return fromTree ?? workspaces.find((w) => w.isDefault)?.id ?? workspaces[0]?.id ?? null;
}

// ───────────── The section (list or one workspace) ─────────────

/** Settings → Workspaces: the list, or one workspace when the URL names it (`&ws=`). */
export function WorkspacesSettings() {
  const [params] = useSearchParams();
  const { wsId: routeWs } = useParams() as { wsId: string };
  const workspaces = useStore((s) => s.workspaces);
  useTreeLoaded();
  const want = params.get('ws');
  if (want) {
    const tab = TABS.includes(params.get('tab') as WorkspaceTab) ? (params.get('tab') as WorkspaceTab) : 'people';
    if (!workspaces.some((w) => w.id === want)) return <Navigate to={workspacesUrl(routeWs)} replace />;
    // A workspace's page lives under its own /w/<id>/ so AppShell loads its members, tags and Teams.
    if (want !== routeWs) return <Navigate to={workspacesUrl(routeWs, want, tab)} replace />;
    return <WorkspaceDetail wsId={want} tab={tab} />;
  }
  return <WorkspaceList />;
}

function WorkspaceList() {
  // In the user's own order: drag a row's grip (or use Move up / Move down in its menu) to change it.
  const workspaces = useSortedWorkspaces(useStore((s) => s.workspaces));
  const listRef = useRef<HTMLDivElement>(null);
  const ids = workspaces.map((w) => w.id);
  const reorder = useListReorder(listRef, ids, setWorkspaceOrder);
  const canReorder = workspaces.length > 1;
  const moveBy = (id: string, delta: -1 | 1) => {
    const i = ids.indexOf(id);
    const next = moveToGap(ids, id, delta < 0 ? i - 1 : i + 2);
    if (next) setWorkspaceOrder(next);
  };
  const user = useStore((s) => s.user!);
  const unified = useUnified((s) => s.unified);
  const tree = useUnified((s) => s.tree);
  const defaultId = useDefaultWorkspaceId();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [savingDefault, setSavingDefault] = useState<string | null>(null);
  const open = (id: string) => navigate(workspacesUrl(id, id, 'people'));
  const countOf = (id: string) => {
    const w = tree?.workspaces.find((x) => x.id === id);
    return w ? w.notebooks.length : null;
  };
  const makeDefault = (id: string) => {
    if (id === defaultId || savingDefault) return;
    setSavingDefault(id);
    setDefaultWorkspace(id)
      .then(() => loadWorkspaces())
      .then(() => toast(`New notebooks and tasks now go to ${workspaces.find((w) => w.id === id)?.name ?? 'that workspace'} by default`))
      .catch(errorToast)
      .finally(() => setSavingDefault(null));
  };

  return (
    <>
      <div className="wsx-toolbar">
        <Button variant="primary" icon={<Plus size={15} />} onClick={() => void newWorkspace(navigate)}>
          New workspace
        </Button>
        <ImportWorkspaceButton />
      </div>
      <section className="card wsx-list-card">
        <div className="wsx-list" role="list" aria-label="Your workspaces" ref={listRef}>
          {workspaces.map((w, i) => {
            const n = countOf(w.id);
            const isDefault = w.id === (savingDefault ?? defaultId); // optimistic while saving
            return (
              <div
                key={w.id}
                role="listitem"
                className={`wsx-row ${reorder.dragging === w.id ? 'is-reordering' : ''}`}
                data-ws-id={w.id}
                data-reorder-id={w.id}
                onClick={() => open(w.id)}
              >
                {canReorder && (
                  <span {...reorder.gripProps(w.id, w.name)}>
                    <GripVertical size={15} aria-hidden="true" />
                  </span>
                )}
                <WsLogo ws={w} />
                <div className="wsx-row-main">
                  <button type="button" className="wsx-row-name truncate" onClick={(e) => (e.stopPropagation(), open(w.id))}>
                    {w.name}
                  </button>
                  <div className="muted small wsx-row-meta">
                    {ROLE_LABEL[w.role]}
                    {n !== null && ` · ${n} notebook${n === 1 ? '' : 's'}`}
                    {isDefault && unified !== false && isMobile && <span className="wsx-badge">Default</span>}
                  </div>
                </div>
                {unified !== false && (
                  <label className="wsx-default" title="New notebooks and standalone tasks go here unless you pick another workspace" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="radio"
                      name="default-workspace"
                      checked={isDefault}
                      aria-label={`Default workspace: ${w.name}`}
                      onChange={() => makeDefault(w.id)}
                    />
                    {!isMobile && <span>Default</span>}
                  </label>
                )}
                <span onClick={(e) => e.stopPropagation()}>
                  <Dropdown buttonClass="btn-ghost icon-btn" placement="bottom-end" title={`Options for ${w.name}`} trigger={<MoreHorizontal size={16} />}>
                    <div className="menu" role="menu">
                      <MenuItem icon={<Users size={15} />} onSelect={() => open(w.id)}>
                        People and settings
                      </MenuItem>
                      <MenuItem icon={<Activity size={15} />} onSelect={() => navigate(`/w/${w.id}/activity`)}>
                        Activity
                      </MenuItem>
                      <MenuItem icon={<Trash2 size={15} />} onSelect={() => navigate(`/w/${w.id}/trash`)}>
                        Trash
                      </MenuItem>
                      {canReorder && (
                        <>
                          <MenuSeparator />
                          {i > 0 && (
                            <MenuItem icon={<ArrowUp size={15} />} onSelect={() => moveBy(w.id, -1)}>
                              Move up
                            </MenuItem>
                          )}
                          {i < workspaces.length - 1 && (
                            <MenuItem icon={<ArrowDown size={15} />} onSelect={() => moveBy(w.id, 1)}>
                              Move down
                            </MenuItem>
                          )}
                        </>
                      )}
                      <MenuSeparator />
                      <MenuItem danger icon={<LogOut size={15} />} onSelect={() => void leaveWorkspace(w, user.id, navigate)}>
                        Leave workspace
                      </MenuItem>
                    </div>
                  </Dropdown>
                </span>
                <ChevronRight size={16} className="muted wsx-chevron" aria-hidden />
              </div>
            );
          })}
          {reorder.indicator}
        </div>
      </section>
      {unified !== false && (
        <p className="muted small wsx-foot">
          Notebooks and tasks from every workspace show up together. The default workspace is where new notebooks and tasks go unless you pick
          another one. Quiet hours and reminders are in <Link to="?scope=personal&s=notifications">Notifications</Link>.
        </p>
      )}
    </>
  );
}

// ───────────── One workspace ─────────────

function WorkspaceDetail({ wsId, tab }: { wsId: string; tab: WorkspaceTab }) {
  const ws = useStore((s) => s.workspaces.find((w) => w.id === wsId))!;
  const ready = useStore((s) => s.wsId === wsId);
  const unified = useUnified((s) => s.unified);
  const defaultId = useDefaultWorkspaceId();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const admin = isAdminRole(ws.role);
  const tabs: { value: WorkspaceTab; label: string; icon: ReactNode }[] = [
    { value: 'people', label: 'People', icon: <Users size={15} /> },
    { value: 'teams', label: 'Teams', icon: <UsersRound size={15} /> },
    { value: 'tags', label: 'Tags', icon: <Tag size={15} /> },
    ...(admin && unified === true ? [{ value: 'notebooks' as const, label: 'Notebooks', icon: <BookOpen size={15} /> }] : []),
    { value: 'general', label: 'General', icon: <SettingsIcon size={15} /> },
  ];
  const current = tabs.some((t) => t.value === tab) ? tab : 'people';
  // Tabs replace the history entry; opening a workspace pushed one, so Back returns to the list.
  const setTab = (t: WorkspaceTab) => navigate(workspacesUrl(wsId, wsId, t), { replace: true });

  return (
    <div className="wsx-detail" data-ws-id={wsId}>
      <Link className="settings-back wsx-back" to={workspacesUrl(wsId)}>
        <ChevronLeft size={18} /> Workspaces
      </Link>
      <header className="wsx-head">
        <WsLogo ws={ws} size="lg" />
        <div className="wsx-head-main">
          <h1 id="settings-title" className="truncate">
            {ws.name}
          </h1>
          <div className="muted small">
            {ROLE_LABEL[ws.role]}
            {wsId === defaultId && unified !== false && <span className="wsx-badge">Default</span>}
          </div>
        </div>
        <div className="wsx-head-links">
          <Link className="btn btn-secondary btn-sm" to={`/w/${wsId}/activity`}>
            <Activity size={14} /> Activity
          </Link>
          <Link className="btn btn-secondary btn-sm" to={`/w/${wsId}/trash`}>
            <Trash2 size={14} /> Trash
          </Link>
        </div>
      </header>
      <Tabs className="wsx-tabs" label={`${ws.name} settings`} value={current} onChange={setTab} tabs={isMobile ? tabs.map((t) => ({ ...t, icon: undefined })) : tabs} />
      <div className="wsx-panel settings-section" role="tabpanel" aria-label={tabs.find((t) => t.value === current)?.label}>
        {!ready ? (
          <SkeletonList rows={4} />
        ) : current === 'people' ? (
          <MembersPanel />
        ) : current === 'teams' ? (
          <TeamsPanel />
        ) : current === 'tags' ? (
          <TagsEditor />
        ) : current === 'notebooks' ? (
          <NotebooksTab wsId={wsId} />
        ) : (
          <GeneralTab ws={ws} />
        )}
      </div>
    </div>
  );
}

// ───────────── Notebooks (owners/admins): names, owners and who has access; never content ─────────────

const GRANT_LABEL = { view: 'View', edit: 'Edit', manage: 'Manage' } as const;

function grantText(g: NotebookGrant, wsName: string): string {
  const who = g.principalKind === 'workspace' ? `Everyone in ${wsName}` : g.principalKind === 'team' ? `Team ${g.name ?? ''}`.trim() : (g.name ?? 'Someone');
  return `${who} · ${GRANT_LABEL[g.role]}`;
}

function NotebooksTab({ wsId }: { wsId: string }) {
  const ws = useStore((s) => s.workspaces.find((w) => w.id === wsId))!;
  const members = useStore((s) => s.members);
  const [list, setList] = useState<AdminNotebook[] | null>(null);
  const load = () =>
    unifiedApi
      .adminNotebooks(wsId)
      .then((r) => setList(r.notebooks))
      .catch((e) => {
        errorToast(e);
        setList([]);
      });
  useEffect(() => {
    void load();
  }, [wsId]);
  const ownerName = (id: string) => members.find((m) => m.id === id)?.name ?? 'A former member';

  const takeOver = async (nb: AdminNotebook) => {
    const ok = await confirmDialog({
      title: `Take over “${nb.name}”?`,
      message: 'You get Manage on it, so you can open it and decide who else has access.',
      confirmLabel: 'Take over',
    });
    if (!ok) return;
    try {
      await unifiedApi.takeOver(nb.id);
      toast(`You can now manage “${nb.name}”`);
      void loadUnifiedTree().catch(() => {});
      void load();
    } catch (e) {
      const code = (e as { code?: string; status?: number }).code;
      if (code === 'has_manager' || (e as { status?: number }).status === 409) toast('Someone can still manage it. Ask them to share it with you.');
      else errorToast(e);
    }
  };

  return (
    <section className="card">
      <p className="muted small card-desc">
        Every notebook in {ws.name}, who owns it and who has access. As {ws.role === 'owner' ? 'an owner' : 'an admin'} you see names only, not what is
        inside; a notebook opens for you once someone shares it with you. When nobody can manage a notebook any more, you can take it over.
      </p>
      {list === null ? (
        <SkeletonList rows={3} />
      ) : list.length === 0 ? (
        <EmptyState icon={<BookOpen size={22} />} title="No notebooks yet" description="Notebooks created in this workspace show up here." />
      ) : (
        <div className="member-list wsx-nb-list">
          {list.map((nb) => {
            const orphan = !nb.grants.some((g) => g.role === 'manage');
            const others = nb.grants.filter((g) => !(g.principalKind === 'user' && g.principalId === nb.createdBy));
            return (
              <div key={nb.id} className="member-row wsx-nb-row" data-notebook={nb.name}>
                <NotebookGlyph color={nb.color} name={nb.name} className="wsx-nb-dot" />
                <div className="grow wsx-nb-main">
                  <div className="setting-title truncate">
                    {nb.name}
                    {nb.inTrash && <span className="wsx-badge is-muted">In Trash</span>}
                  </div>
                  <div className="muted small">Owner: {ownerName(nb.createdBy)}</div>
                  <div className="wsx-grants">
                    {others.length === 0 ? (
                      <span className="muted small">Only the owner</span>
                    ) : (
                      others.map((g) => (
                        <span key={`${g.principalKind}-${g.principalId}`} className="chip">
                          {grantText(g, ws.name)}
                        </span>
                      ))
                    )}
                  </div>
                </div>
                {nb.mine && !nb.inTrash ? (
                  <Link className="btn btn-secondary btn-sm" to={`/w/${wsId}/notes?nb=${encodeURIComponent(nb.id)}`}>
                    Open
                  </Link>
                ) : orphan && !nb.inTrash ? (
                  <Button size="sm" onClick={() => void takeOver(nb)}>
                    Take over
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ───────────── General: rename, default, backups and imports, Activity/Trash, leave, delete ─────────────

function GeneralTab({ ws }: { ws: Workspace }) {
  const user = useStore((s) => s.user!);
  const navigate = useNavigate();
  const unified = useUnified((s) => s.unified);
  const defaultId = useDefaultWorkspaceId();
  const [wsName, setWsName] = useState(ws.name);
  useEffect(() => setWsName(ws.name), [ws.name]);
  const isAdmin = isAdminRole(ws.role);
  const oneNote = useOneNoteEnabled();
  return (
    <>
      <Card>
        <form
          className="row gap-10 align-end"
          onSubmit={(e) => {
            e.preventDefault();
            patch(`/workspaces/${ws.id}`, { name: wsName.trim() })
              .then(() => loadWorkspaces())
              .then(() => void loadUnifiedTree().catch(() => {}))
              .then(() => toast('Workspace renamed'))
              .catch(errorToast);
          }}
        >
          <div className="grow">
            <Input label="Workspace name" value={wsName} disabled={!isAdmin} onChange={(e) => setWsName(e.target.value)} />
          </div>
          {isAdmin && (
            <Button type="submit" disabled={!wsName.trim() || wsName === ws.name}>
              Rename
            </Button>
          )}
        </form>
        <div className="setting-row wsx-setting wsx-icon-setting">
          <div className="grow">
            <div className="setting-title">Icon</div>
            <div className="muted small">{isAdmin ? 'Shown wherever this workspace is named, so it never looks like a notebook.' : 'Only owners and admins can change it.'}</div>
            <WorkspaceIconPicker
              icon={ws.icon ?? null}
              iconColor={ws.iconColor ?? null}
              disabled={!isAdmin}
              onChange={(v) =>
                void patch(`/workspaces/${ws.id}`, v)
                  .then(() => loadWorkspaces())
                  .then(() => void loadUnifiedTree().catch(() => {}))
                  .catch(errorToast)
              }
            />
          </div>
        </div>
        <p className="muted small">
          Your role: <strong>{ws.role}</strong> — {ROLE_HELP[ws.role]}
        </p>
        {unified !== false && (
          <div className="setting-row wsx-setting">
            <div className="grow">
              <div className="setting-title">Default workspace</div>
              <div className="muted small">
                {ws.id === defaultId ? 'New notebooks and standalone tasks go here unless you pick another workspace.' : 'Make this the workspace new notebooks and standalone tasks go to.'}
              </div>
            </div>
            {ws.id === defaultId ? (
              <span className="wsx-badge">Default</span>
            ) : (
              <Button
                size="sm"
                onClick={() =>
                  void setDefaultWorkspace(ws.id)
                    .then(() => loadWorkspaces())
                    .then(() => toast(`${ws.name} is now your default workspace`))
                    .catch(errorToast)
                }
              >
                Make default
              </Button>
            )}
          </div>
        )}
      </Card>
      <Card title="Activity and Trash" description="Who changed what in this workspace, and what was deleted in the last 60 days.">
        <div className="row wrap gap-10">
          <Link className="btn btn-secondary" to={`/w/${ws.id}/activity`}>
            <Activity size={15} /> Open Activity
          </Link>
          <Link className="btn btn-secondary" to={`/w/${ws.id}/trash`}>
            <Trash2 size={15} /> Open Trash
          </Link>
        </div>
      </Card>
      <Card
        title="Backup and import"
        description={
          isAdmin
            ? 'Export downloads a .zip with every page as Markdown, all tasks, attachments and a full backup. Import creates a new workspace from such a .zip.'
            : 'Import creates a new workspace from an exported .zip.'
        }
      >
        <WorkspaceData wsId={ws.id} canExport={isAdmin} />
      </Card>
      {oneNote && ws.role !== 'viewer' && (
        <Card title="Import from OneNote" description="Sign in with Microsoft, pick notebooks, and they are imported into this workspace as private notebooks with their sections, pages, images, attachments and to-dos (as tasks).">
          <OneNoteImport wsId={ws.id} />
        </Card>
      )}
      {ws.role !== 'viewer' && (
        <Card title={t('import.evernote.title')} description={t('import.evernote.description')}>
          <EvernoteImport wsId={ws.id} />
        </Card>
      )}
      <Card>
        <div className="setting-row">
          <div className="grow">
            <div className="setting-title">Leave workspace</div>
            <div className="muted small">You lose access to its notebooks, pages and tasks until someone adds you again.</div>
          </div>
          <Button icon={<LogOut size={15} />} onClick={() => void leaveWorkspace(ws, user.id, navigate)}>
            Leave workspace
          </Button>
        </div>
      </Card>
      {ws.role === 'owner' && (
        <Card title="Danger zone" tone="danger" description="Deleting a workspace removes every notebook, page and task in it for everyone. This can’t be undone.">
          <Button
            variant="danger"
            icon={<Trash2 size={15} />}
            onClick={async () => {
              const typed = await promptDialog({
                title: 'Delete this workspace?',
                message: `This deletes every notebook, page and task in it, for everyone. It can’t be undone. Type the workspace name (“${ws.name}”) to confirm.`,
                label: 'Workspace name',
                confirmLabel: 'Delete workspace',
              });
              if (typed !== ws.name) return;
              try {
                await del(`/workspaces/${ws.id}`);
                const left = await loadWorkspaces();
                void loadUnifiedTree().catch(() => {});
                const next = left.find((w) => w.isDefault) ?? left[0];
                navigate(next ? workspacesUrl(next.id) : '/');
              } catch (e) {
                // Identity core authority (Q9): workspaces are closed on the organisation's page at the core.
                const url = e instanceof ApiError && e.code === 'manage_at_core' && typeof e.details?.url === 'string' ? e.details.url : null;
                if (url && (await confirmDialog({ title: t('workspaces.closeAtCoreTitle'), message: e instanceof Error ? e.message : '', confirmLabel: t('workspaces.closeAtCoreOpen') })))
                  window.open(url, '_blank', 'noopener');
                else if (!url) errorToast(e);
              }
            }}
          >
            Delete workspace
          </Button>
        </Card>
      )}
    </>
  );
}
