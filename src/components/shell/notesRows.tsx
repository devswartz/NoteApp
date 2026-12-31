// Rows of the Notes panels: the section tree (recursive, ready for Track 3's
// subsections), page rows, and the notebook options menu. Moved from Sidebar.tsx
// with every capability kept: context menus, inline rename, duplicate, move,
// share, private notebooks, colours, delete, drag and drop and task counts.
import { PageKindIcon } from '../PageKindIcon.tsx';
import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  FileCog,
  FileUp,
  FolderInput,
  FolderPlus,
  LayoutDashboard,
  LayoutTemplate,
  Globe,
  Link2,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  Star,
  StarOff,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { patch, post } from '../../api.ts';
import { errorToast, toast, useStore } from '../../store.ts';
import { IconButton, MenuItem, MenuSeparator, useContextMenu, useIsMobile } from '../ui.tsx';
import { ui } from '../../store/ui.ts';
import type { Notebook, PageMeta, Section } from '../../../shared/types.ts';
import { sidebar, useSidebar } from './sidebarState.ts';
import { useUnified } from '../../store/unified.ts';
import { moveTargets, openMoveNotebook } from './MoveNotebookDialog.tsx';
import { byPos, clearPageSel, dragProps, dropFromPageSel, dropClass, dropPages, dropProps, moveSection, openPageId, pagesFor, selectPageClick, useDnd, usePageSel } from './treeDnd.ts';
import { confirmDialog, promptDialog } from './dialogs.tsx';
import { movePagesToTrash, moveToTrash } from '../../lib/trash.ts';
import { importPdfAsPage } from '../../printout/importPdf.ts';
import { lockPageFlow, removeLockFlow } from '../LockedNotes.tsx';

const NOT_PRIVATE_HINT = 'Only pages only you can see can be locked. Move it to a private notebook first.';
import { openShareDialog } from '../sharing/ShareDialog.tsx';
import { childSections, sectionScreen, sectionTarget } from './navState.ts';
import { MAX_SECTION_DEPTH, sectionDepth } from '../../../shared/sections.ts';
import { DefaultTemplateItems, NewFromTemplateItems, SectionDefaultBadge } from './SectionTemplates.tsx';
import { FollowMenuEntry, FollowMenuItems } from '../sharing/FollowMenu.tsx';
import { t } from '../../i18n/index.ts';

/** A menu with sub-views ("New page from template ▸"): state lives here, so it resets each time the menu opens. */
function MenuViews({ children }: { children: (view: string, setView: (v: string) => void) => React.ReactNode }) {
  const [view, setView] = useState('main');
  return <>{children(view, setView)}</>;
}

/** What "Move to…" moves. `ids`: the selected pages that go together, when the page is one of several selected. */
export type MoveItem = { kind: 'page' | 'section'; id: string; ids?: string[] } | null;

export interface NodeProps {
  wsId: string;
  collapsed: Record<string, boolean>;
  editing: string | null;
  setEditing: (id: string | null) => void;
  canEdit: boolean;
  /** `template`: 'default' (the usual: the section's default template, if any), a template id, or null for a blank page. */
  createPage: (sectionId: string, template?: 'default' | string | null) => void;
  setMoving: (m: MoveItem) => void;
}

export function RenameInput({ value, onDone }: { value: string; onDone: (v: string | null) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  return (
    <input
      ref={ref}
      className="input input-sm sb-rename"
      aria-label="New name"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v.trim() && v !== value ? v.trim() : null)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(v.trim() && v !== value ? v.trim() : null);
        if (e.key === 'Escape') onDone(null);
      }}
      onClick={(e) => (e.stopPropagation(), e.preventDefault())}
    />
  );
}

const PALETTE = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b'];
export function ColorRow({ value, onPick }: { value: string; onPick: (c: string) => void }) {
  return (
    <div className="color-row" role="group" aria-label="Colour">
      {PALETTE.map((c) => (
        <button key={c} type="button" className="swatch" style={{ background: c }} onClick={() => onPick(c)} aria-label={`Colour ${c}`} aria-pressed={c === value}>
          {c === value && <Check size={12} color="#fff" />}
        </button>
      ))}
    </div>
  );
}

/** "⋯" button that opens the same menu as right-click. */
export function RowMenuButton({ label, openAt }: { label: string; openAt: (x: number, y: number) => void }) {
  return (
    <IconButton
      label={label}
      size="sm"
      tooltip={false}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openAt(r.left, r.bottom + 2);
      }}
    >
      <MoreHorizontal size={15} />
    </IconButton>
  );
}

/**
 * The notebook options menu (right-click on the notebook picker, or its "⋯").
 * Unified workspaces (`myRole` from GET /tree): "Share…" and "Delete notebook" only with Manage; the Share dialog's
 * "Everyone in <workspace>" row replaces "Share with workspace / Make private". Older servers: by owner / admin.
 */
export function NotebookMenu({ nb, canEdit, isMine, isAdmin, onRename }: { nb: Notebook; canEdit: boolean; isMine: boolean; isAdmin: boolean; onRename: () => void }) {
  const unified = useUnified((s) => s.unified === true);
  const myRole = useUnified((s) => s.tree?.workspaces.find((w) => w.id === nb.workspaceId)?.notebooks.find((n) => n.id === nb.id)?.myRole);
  const canManage = unified ? myRole === 'manage' : isMine;
  const canDelete = unified ? myRole === 'manage' : isMine || isAdmin;
  // Move to another workspace: Manage on it, and member or above in at least one other workspace.
  const canMoveWorkspace = useUnified((s) => unified && myRole === 'manage' && moveTargets(s.tree?.workspaces, nb.workspaceId).length > 0);
  const newSection = async () => {
    const name = await promptDialog({ title: `New section in ${nb.name}`, label: 'Name', confirmLabel: 'Create' });
    if (name) post(`/notebooks/${nb.id}/sections`, { name }).then(() => sidebar.toggleNode(nb.id, false)).catch(errorToast);
  };
  return (
    <MenuViews>
      {(view, setView) =>
        view === 'follow' ? (
          <FollowMenuItems notebookId={nb.id} onBack={() => setView('main')} />
        ) : (
          <div className="menu" role="menu">
            {canEdit && (
              <MenuItem icon={<Plus size={15} />} onSelect={newSection}>
                New section
              </MenuItem>
            )}
            {canEdit && (
              <MenuItem icon={<Pencil size={15} />} onSelect={onRename}>
                Rename
              </MenuItem>
            )}
            {canManage && (
              <MenuItem icon={<UserPlus size={15} />} onSelect={() => openShareDialog(nb.id)}>
                {unified ? 'Share…' : 'Share with people…'}
              </MenuItem>
            )}
            {canMoveWorkspace && (
              <MenuItem icon={<FolderInput size={15} />} onSelect={() => openMoveNotebook({ id: nb.id, name: nb.name, workspaceId: nb.workspaceId })}>
                {t('moveNotebook.menu')}
              </MenuItem>
            )}
            {isMine && !unified && (
              <MenuItem
                icon={nb.visibility === 'private' ? <Globe size={15} /> : <Lock size={15} />}
                onSelect={() =>
                  patch<{ removedPageShares?: number }>(`/notebooks/${nb.id}`, { visibility: nb.visibility === 'private' ? 'shared' : 'private' })
                    .then((r) => {
                      const n = r.removedPageShares ?? 0; // single-page shares others granted end (#98)
                      toast(nb.visibility === 'private' ? 'Notebook shared with the workspace' : `Notebook is now private to you${n ? `; ${n} page ${n === 1 ? 'share' : 'shares'} by others ended` : ''}`);
                    })
                    .catch(errorToast)
                }
              >
                {nb.visibility === 'private' ? 'Share with workspace' : 'Make private'}
              </MenuItem>
            )}
            <FollowMenuEntry notebookId={nb.id} open={() => setView('follow')} />
            <MenuItem icon={<Printer size={15} />} onSelect={() => void import('../../print/print.ts').then((m) => m.printWithContentsChoice({ kind: 'notebook', id: nb.id }))}>
              Print…
            </MenuItem>
            {canEdit && <ColorRow value={nb.color} onPick={(color) => patch(`/notebooks/${nb.id}`, { color }).catch(errorToast)} />}
            {canDelete && (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={<Trash2 size={15} />}
                  danger
                  onSelect={async () => {
                    const ok = await confirmDialog({
                      title: `Delete “${nb.name}”?`,
                      message: 'It moves to the Trash with all its sections and pages, and stays there for 60 days. Its tasks go to the Trash with it. You can restore it all from the Trash.',
                      confirmLabel: 'Move to Trash',
                      danger: true,
                    });
                    if (ok) void moveToTrash('notebook', nb.id, nb.name);
                  }}
                >
                  Delete notebook
                </MenuItem>
              </>
            )}
          </div>
        )
      }
    </MenuViews>
  );
}

/**
 * One section and, recursively, its subsections. Clicking selects it (opens its
 * last page). With `folded` (narrow windows, phones) the section's pages are
 * listed under it too, since there is no second panel.
 */
export function SectionNode({ section, selectedId, folded, depth = 0, ...p }: NodeProps & { section: Section; selectedId: string | null; folded: boolean; depth?: number }) {
  const tree = useStore((s) => s.tree);
  const navigate = useNavigate();
  const drop = useDnd((s) => s.drop);
  const subs = childSections(tree, section.notebookId, section.id);
  const pages = tree.pages.filter((pg) => pg.sectionId === section.id).sort(byPos);
  const selected = selectedId === section.id;
  const hasChildren = subs.length > 0 || (folded && (pages.length > 0 || p.canEdit));
  const isCollapsed = hasChildren && !!p.collapsed[section.id];
  const canNest = sectionDepth(tree, section.id) < MAX_SECTION_DEPTH;
  const createSubsection = async () => {
    const name = await promptDialog({ title: `New subsection in ${section.name}`, label: 'Name', confirmLabel: 'Create' });
    if (name) post(`/notebooks/${section.notebookId}/sections`, { name, parentId: section.id }).then(() => sidebar.toggleNode(section.id, false)).catch(errorToast);
  };
  const menu = useContextMenu(() => (
    <MenuViews>
      {(view, setView) =>
        view === 'from-template' ? (
          <div className="menu" role="menu" aria-label="New page from template">
            <MenuItem icon={<ChevronLeft size={15} />} onSelect={() => setView('main')} keepOpen>
              New page from template
            </MenuItem>
            <MenuSeparator />
            <NewFromTemplateItems sectionId={section.id} pick={(t) => p.createPage(section.id, t)} />
          </div>
        ) : view === 'default' ? (
          <div className="menu" role="menu" aria-label="Default template">
            <DefaultTemplateItems sectionId={section.id} onBack={() => setView('main')} />
          </div>
        ) : (
    <div className="menu" role="menu">
      <MenuItem icon={<LayoutDashboard size={15} />} onSelect={() => p.createPage(section.id)}>
        New page
      </MenuItem>
      <MenuItem icon={<LayoutTemplate size={15} />} onSelect={() => setView('from-template')} keepOpen hint={<ChevronRight size={13} />}>
        New page from template
      </MenuItem>
      <MenuItem icon={<FileUp size={15} />} onSelect={() => void importPdfAsPage(section.id, (id) => navigate(`/w/${p.wsId}/p/${id}`))}>
        Import PDF…
      </MenuItem>
      <MenuItem icon={<FileCog size={15} />} onSelect={() => setView('default')} keepOpen>
        Default template…
      </MenuItem>
      {canNest && (
        <MenuItem icon={<FolderPlus size={15} />} onSelect={createSubsection}>
          New subsection
        </MenuItem>
      )}
      <MenuItem icon={<Pencil size={15} />} onSelect={() => p.setEditing(section.id)}>
        Rename
      </MenuItem>
      <MenuItem icon={<Copy size={15} />} onSelect={() => post(`/sections/${section.id}/copy`, {}).then(() => toast('Section duplicated')).catch(errorToast)}>
        Duplicate
      </MenuItem>
      <MenuItem icon={<FolderInput size={15} />} onSelect={() => p.setMoving({ kind: 'section', id: section.id })}>
        Move to…
      </MenuItem>
      <MenuItem icon={<Printer size={15} />} onSelect={() => void import('../../print/print.ts').then((m) => m.printWithContentsChoice({ kind: 'section', id: section.id }))}>
        Print…
      </MenuItem>
      <ColorRow value={section.color} onPick={(color) => patch(`/sections/${section.id}`, { color }).catch(errorToast)} />
      <MenuSeparator />
      <MenuItem
        icon={<Trash2 size={15} />}
        danger
        onSelect={async () => {
          void moveToTrash('section', section.id, section.name);
        }}
      >
        Delete section
      </MenuItem>
    </div>
        )
      }
    </MenuViews>
  ));
  const isMobile = useIsMobile();
  const open = () => {
    if (!isMobile) return void navigate(sectionTarget(p.wsId, section.id));
    ui.setSidebar(false); // phones: the section's pages, not one of them
    navigate(sectionScreen(p.wsId, section.id));
  };
  return (
    <div className="sec" role="none">
      <div
        className={`sb-row sec-row ${selected ? 'is-selected' : ''} ${dropClass(section.id, drop)}`}
        role="treeitem"
        aria-selected={selected}
        aria-expanded={hasChildren ? !isCollapsed : undefined}
        aria-level={depth + 1}
        data-node={section.id}
        tabIndex={0}
        style={{ paddingLeft: 6 + depth * 14 }}
        onClick={open}
        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && open()}
        {...(p.canEdit ? menu.bind : {})}
        {...dragProps('section', section.id, p.canEdit)}
        {...(p.canEdit
          ? dropProps('section', section.id, (where) => {
              const drag = useDnd.getState().drag;
              if (drag?.kind === 'section')
                void (where === 'inside'
                  ? moveSection(drag.id, section.notebookId, section.id, null, 'inside')
                  : moveSection(drag.id, section.notebookId, section.parentId ?? null, section.id, where));
              if (drag?.kind === 'page' || drag?.kind === 'favorite') void dropPages(drag, section.id, null, 'inside');
            })
          : {})}
      >
        <span
          className={`chev ${hasChildren ? '' : 'is-leaf'}`}
          aria-hidden="true"
          onClick={(e) => {
            if (!hasChildren) return;
            e.stopPropagation();
            sidebar.toggleNode(section.id);
          }}
        >
          {hasChildren && (isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />)}
        </span>
        <span className="sec-tab" style={{ background: section.color }} />
        {p.editing === section.id ? (
          <RenameInput
            value={section.name}
            onDone={(v) => {
              p.setEditing(null);
              if (v) patch(`/sections/${section.id}`, { name: v }).catch(errorToast);
            }}
          />
        ) : (
          <span className="truncate sb-label">{section.name}</span>
        )}
        <SectionDefaultBadge sectionId={section.id} />
        {!folded && pages.length > 0 && <span className="sb-count subtle" aria-label={`${pages.length} pages`}>{pages.length}</span>}
        {p.canEdit && (
          <div className="sb-row-actions" onClick={(e) => e.stopPropagation()}>
            <IconButton label="New page" size="sm" tooltip={false} onClick={() => p.createPage(section.id)}>
              <Plus size={14} />
            </IconButton>
            <RowMenuButton label="Section options" openAt={menu.openAt} />
          </div>
        )}
      </div>
      {menu.menu}
      {hasChildren && !isCollapsed && (
        <div className="sec-children" role="group">
          {subs.map((s) => (
            <SectionNode key={s.id} section={s} selectedId={selectedId} folded={folded} depth={depth + 1} {...p} />
          ))}
          {folded && pages.map((pg) => <PageRow key={pg.id} page={pg} indent={depth + 1} {...p} />)}
          {folded && !pages.length && p.canEdit && (
            <button className="sb-row page-row sb-new-page muted" style={{ paddingLeft: 6 + (depth + 1) * 14 + 20 }} onClick={() => p.createPage(section.id)}>
              <Plus size={14} aria-hidden className="sb-new-page-icon" />
              <span className="truncate">New page</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function PageRow({ page, favorite, flat, draggable = true, indent, ...p }: NodeProps & { page: PageMeta; favorite?: boolean; flat?: boolean; draggable?: boolean; indent?: number }) {
  const openTasks = useStore((s) => {
    let n = 0;
    for (const t of Object.values(s.tasks)) if (t.pageId === page.id && t.status === 'open') n++;
    return n;
  });
  const isFav = useSidebar((s) => s.favs.includes(page.id));
  // Only a page nobody else can see may be locked (the server decides; this hides the obvious no's): its own private
  // notebook, or a workspace with nobody else in it.
  const lockable = useStore((s) => {
    const sec = s.tree.sections.find((x) => x.id === page.sectionId);
    const nb = sec && s.tree.notebooks.find((n) => n.id === sec.notebookId);
    return (!!nb && nb.visibility === 'private' && nb.createdBy === s.user?.id) || s.members.length <= 1;
  });
  const drop = useDnd((s) => s.drop);
  const multi = usePageSel((s) => !favorite && !flat && s.ids.includes(page.id));
  // The selection belongs to the list on screen: when this row leaves it, the page leaves the selection.
  const listed = !favorite && !flat;
  useEffect(() => (listed ? () => dropFromPageSel(page.id) : undefined), [listed, page.id]);
  const navigate = useNavigate();
  const rowId = favorite ? `fav-${page.id}` : flat ? `recent-${page.id}` : page.id;
  const menu = useContextMenu(() => (
    <div className="menu" role="menu">
      <MenuItem icon={isFav ? <StarOff size={15} /> : <Star size={15} />} onSelect={() => sidebar.toggleFavorite(page.id)}>
        {isFav ? 'Remove from favourites' : 'Add to favourites'}
      </MenuItem>
      <MenuItem
        icon={<Link2 size={15} />}
        onSelect={() => {
          const url = `${location.origin}/w/${p.wsId}/p/${page.id}`;
          navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => toast(url));
        }}
      >
        Copy link
      </MenuItem>
      {p.canEdit && (
        <>
          <MenuItem icon={<Pencil size={15} />} onSelect={() => p.setEditing(rowId)}>
            Rename
          </MenuItem>
          {page.locked ? (
            <MenuItem icon={<LockOpen size={15} />} onSelect={() => void removeLockFlow(page.id)}>
              Remove lock…
            </MenuItem>
          ) : (
            <MenuItem icon={<Lock size={15} />} disabled={!lockable} note={lockable ? undefined : NOT_PRIVATE_HINT} onSelect={() => void lockPageFlow(page.id)}>
              Lock page
            </MenuItem>
          )}
          {!page.locked && <MenuItem
            icon={<Copy size={15} />}
            onSelect={() =>
              post<{ id: string }>(`/pages/${page.id}/copy`, {})
                .then(({ id }) => navigate(`/w/${p.wsId}/p/${id}`))
                .catch(errorToast)
            }
          >
            Duplicate
          </MenuItem>}
          <MenuItem icon={<FolderInput size={15} />} onSelect={() => p.setMoving({ kind: 'page', id: page.id, ids: multi ? pagesFor(page.id) : undefined })}>
            Move to…
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={15} />}
            danger
            onSelect={async () => {
              // A row of a multi-selection deletes the whole selection, as "Move to…" above moves it.
              const ids = multi ? pagesFor(page.id) : [page.id];
              if (ids.length < 2) return void moveToTrash('page', page.id, page.title);
              void movePagesToTrash(ids, () => {
                clearPageSel();
                // The open page was one of them: leave it, as deleting it from its own menu does.
                if (ids.includes(openPageId() ?? '')) navigate(`/w/${p.wsId}/notes`);
              });
            }}
          >
            {multi && pagesFor(page.id).length > 1 ? t('deletePages.menu', { count: pagesFor(page.id).length }) : 'Delete page'}
          </MenuItem>
        </>
      )}
    </div>
  ));
  const dragKind = favorite ? 'favorite' : 'page';
  return (
    <>
      <NavLink
        to={`/w/${p.wsId}/p/${page.id}`}
        className={({ isActive }) => `sb-row page-row ${isActive ? 'is-active' : ''} ${multi ? 'is-multi' : ''} ${dropClass(rowId, drop)}`}
        role="treeitem"
        aria-selected={multi || undefined}
        data-page-id={favorite || flat ? undefined : page.id}
        onClick={(e) => {
          // Ctrl/Cmd-click and Shift-click select pages without opening them; a plain click resets and opens.
          if (!favorite && !flat && p.canEdit && selectPageClick(e, page.id)) e.preventDefault();
        }}
        style={indent ? { paddingLeft: 6 + indent * 14 + 20 } : undefined}
        {...menu.bind}
        // Viewers can still reorder their favourites (stored on this device only),
        // but nothing that moves pages on the server is draggable or a drop target for them.
        {...dragProps(dragKind, page.id, (p.canEdit || !!favorite) && (draggable || !!favorite))}
        {...(flat || (!favorite && !p.canEdit) || (!favorite && !draggable)
          ? {}
          : dropProps(dragKind, rowId, (where) => {
              const drag = useDnd.getState().drag;
              if (!drag) return;
              if (favorite) {
                if (drag.kind === 'page' && !sidebar.isFavorite(drag.id)) sidebar.toggleFavorite(drag.id);
                const rest = useSidebar.getState().favs.filter((x) => x !== drag.id);
                const i = rest.indexOf(page.id);
                sidebar.moveFavorite(drag.id, where === 'after' ? i + 1 : i);
              } else if (drag.kind === 'page' || drag.kind === 'favorite') void dropPages(drag, page.sectionId, page.id, where);
            }))}
      >
        {page.locked ? (
          <Lock size={14} className="muted sb-lock-icon" aria-label="Locked" />
        ) : page.icon ? (
          <span className="page-emoji">{page.icon}</span>
        ) : (
          <PageKindIcon kind={page.kind} size={14} className="muted" />
        )}
        {p.editing === rowId ? (
          <RenameInput
            value={page.title}
            onDone={(v) => {
              p.setEditing(null);
              if (v) patch(`/pages/${page.id}`, { title: v }).catch(errorToast);
            }}
          />
        ) : (
          <span className="truncate sb-label">{page.title || 'Untitled'}</span>
        )}
        {openTasks > 0 && !page.locked && (
          <span className="sb-count subtle" title={`${openTasks} open task(s)`}>
            <CircleCheck size={11} /> {openTasks}
          </span>
        )}
        <div className="sb-row-actions" onClick={(e) => (e.preventDefault(), e.stopPropagation())}>
          <RowMenuButton label="Page options" openAt={menu.openAt} />
        </div>
      </NavLink>
      {menu.menu}
    </>
  );
}

/** Up/Down move between rows; Left/Right collapse/expand (or go to the parent). */
export function treeKeys(e: React.KeyboardEvent<HTMLElement>) {
  const t = e.target as HTMLElement;
  if (!t.classList.contains('sb-row') && !t.classList.contains('sb-item')) return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.sb-item, .sb-row')].filter((r) => r.offsetParent !== null);
  const i = rows.indexOf(t);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    rows[e.key === 'Home' ? 0 : rows.length - 1]?.focus();
  } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && t.dataset.node) {
    const expanded = t.getAttribute('aria-expanded');
    if (e.key === 'ArrowRight' && expanded === 'false') (e.preventDefault(), sidebar.toggleNode(t.dataset.node, false));
    else if (e.key === 'ArrowLeft' && expanded === 'true') (e.preventDefault(), sidebar.toggleNode(t.dataset.node, true));
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      t.closest('[role=group]')?.parentElement?.querySelector<HTMLElement>(':scope > .sb-row')?.focus();
    }
  }
}
