// The Notes view's panels (OneNote-style):
//   panel 1 (NotesPanel): notebook picker, favourites, recent pages and the
//            selected notebook's section tree;
//   panel 2 (PagesPanel): the pages of the selected section (new page, sort,
//            drag to reorder). Only its own pages: its subsections show in the
//            section tree (panel 1), as in OneNote, not a second time here.
// On narrow windows and phones there is no panel 2: `folded` lists each
// section's pages under it in the tree instead.
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowDownUp, BookPlus, Building2, ChevronDown, Clock, FilePlus, Lock, Plus } from 'lucide-react';
import { workspacesUrl } from '../../pages/settings/WorkspacesNav.tsx';
import { t } from '../../i18n/index.ts';
import { patch, post } from '../../api.ts';
import { errorToast, useStore } from '../../store.ts';
import { unifiedNotebook, unifiedSection, useUnified, workspaceOfPage } from '../../store/unified.ts';
import { NotebookGroups } from './NotebookGroups.tsx';
import { Dropdown, IconButton, MenuItem, MenuLabel, MenuSeparator, useContextMenu, useIsMobile } from '../ui.tsx';
import { ui } from '../../store/ui.ts';
import type { Notebook, PageMeta, Tree } from '../../../shared/types.ts';
import { sidebar, useSidebar, type PageSort } from './sidebarState.ts';
import { byPos, dragProps, dropClass, dropPages, dropProps, moveNotebook, useDnd } from './treeDnd.ts';
import { promptDialog } from './dialogs.tsx';
import { openNewNotebook } from './NewNotebookDialog.tsx';
import { SharedWithMe } from '../sharing/SharedWithMe.tsx';
import { useShared } from '../sharing/sharedPages.ts';
import { childSections, notebookScreen, notebookTarget, splitNotebooks, type NotesSelection } from './navState.ts';
import { NotebookMenu, PageRow, RenameInput, RowMenuButton, SectionNode, treeKeys, type NodeProps } from './notesRows.tsx';
import { NotebookGlyph } from '../WorkspaceIcon.tsx';


export function NotesPanel({ sel, folded, isAdmin, ...p }: NodeProps & { sel: NotesSelection; folded: boolean; isAdmin: boolean }) {
  const tree = useStore((s) => s.tree);
  const treeLoaded = useStore((s) => s.treeLoaded);
  const me = useStore((s) => s.user!.id);
  // Favourites and recent pages span every workspace (unified workspaces): pages of other workspaces come from /tree.
  const favorites = useSidebar((s) => s.favs);
  const recent = useSidebar((s) => s.recents);
  const utree = useUnified((s) => s.tree);
  const location = useLocation();
  const nb = tree.notebooks.find((n) => n.id === sel.notebookId);
  const pageById = new Map([...(utree?.pages ?? []), ...tree.pages].map((pg) => [pg.id, pg]));
  /** Props for a favourite / recent row: a page of another workspace opens there, editable by its notebook's role. */
  const rowProps = (pg: PageMeta): NodeProps => {
    if (tree.pages.some((x) => x.id === pg.id)) return p;
    const ws = workspaceOfPage(pg.id) ?? p.wsId;
    const role = unifiedNotebook(unifiedSection(pg.sectionId)?.notebookId)?.myRole;
    const wsRole = useStore.getState().workspaces.find((w) => w.id === ws)?.role;
    return { ...p, wsId: ws, canEdit: wsRole !== undefined && wsRole !== 'viewer' && role !== undefined && role !== 'view' };
  };
  const favPages = favorites.map((id) => pageById.get(id)).filter((pg): pg is PageMeta => !!pg);
  const recentPages = recent
    .map((id) => pageById.get(id))
    .filter((pg): pg is PageMeta => !!pg && !favorites.includes(pg.id) && !location.pathname.endsWith(`/p/${pg.id}`))
    .slice(0, 5);
  const sections = nb ? childSections(tree, nb.id, null) : [];
  const newSection = async () => {
    if (!nb) return;
    const name = await promptDialog({ title: `New section in ${nb.name}`, label: 'Name', confirmLabel: 'Create' });
    if (name) post(`/notebooks/${nb.id}/sections`, { name }).catch(errorToast);
  };

  return (
    <>
      <div className="panel-head">
        {nb ? (
          <NotebookPicker nb={nb} isMine={nb.createdBy === me} isAdmin={isAdmin} {...p} />
        ) : (
          <NotebookPicker nb={null} isMine={false} isAdmin={isAdmin} {...p} />
        )}
      </div>
      <div className="sb-scroll" onKeyDown={treeKeys}>
        <Group id="fav:all" title="Favourites" dropTarget hidden={!favPages.length}>
          {favPages.map((pg) => (
            <PageRow key={pg.id} page={pg} {...rowProps(pg)} favorite />
          ))}
          {!favPages.length && <div className="sb-empty muted small">Drop a page here to pin it</div>}
        </Group>

        {recentPages.length > 0 && (
          <Group id="recent:all" title="Recent" icon={<Clock size={12} />} defaultClosed>
            {recentPages.map((pg) => (
              <PageRow key={pg.id} page={pg} {...rowProps(pg)} flat />
            ))}
          </Group>
        )}

        {nb && (
          <Group
            id={`sections:${p.wsId}`}
            title="Sections"
            action={
              p.canEdit && (
                <IconButton label="New section" size="sm" onClick={newSection}>
                  <Plus size={15} />
                </IconButton>
              )
            }
          >
            <div role="tree" aria-label="Sections">
              {sections.map((s) => (
                <SectionNode key={s.id} section={s} selectedId={sel.sectionId} folded={folded} {...p} />
              ))}
            </div>
            {!sections.length && (
              <div className="sb-empty muted small">
                No sections yet.
                {p.canEdit && (
                  <button className="link" onClick={newSection}>
                    Add one
                  </button>
                )}
              </div>
            )}
          </Group>
        )}
        {!treeLoaded && <TreeSkeleton />}
        {treeLoaded && !tree.notebooks.length && (
          <div className="sb-empty muted small">
            No notebooks yet.
            {p.canEdit && (
              <button className="link" onClick={openNewNotebook}>
                Create one
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The notebook dropdown. Unified workspaces: every notebook the user can see, grouped by workspace
 * (NotebookGroups.tsx), then pages shared one by one. Older servers: my notebooks, then "Shared with me" (others'
 * notebooks and single shared pages) of the current workspace.
 */
function NotebookPicker({ nb, isMine, isAdmin, ...p }: NodeProps & { nb: Notebook | null; isMine: boolean; isAdmin: boolean }) {
  const tree = useStore((s) => s.tree);
  const me = useStore((s) => s.user!.id);
  const sharedPages = useShared((s) => s.pages.length);
  const unified = useUnified((s) => s.unified === true && s.treeLoaded);
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const drop = useDnd((s) => s.drop);
  const { mine, shared } = splitNotebooks(tree.notebooks, me);
  const workspaces = useStore((s) => s.workspaces);
  useUnified((s) => s.tree); // the menu's notebook can be one of another workspace
  // One menu for the header and every row of the dropdown: `target` is the row it was opened on (null: the header,
  // i.e. the open notebook). It lives here, not in the row: choosing an item closes the dropdown.
  const [target, setTarget] = useState<string | null>(null);
  const closeList = useRef<() => void>(() => {});
  const targetNb = target === null || target === nb?.id ? nb : (unifiedNotebook(target) ?? tree.notebooks.find((n) => n.id === target) ?? null);
  /** May the user edit `n`? Its own workspace role and grant, not those of the open notebook. */
  const canEditNb = (n: Notebook) => {
    if (n.id === nb?.id || !unified) return p.canEdit;
    const role = workspaces.find((w) => w.id === n.workspaceId)?.role;
    return role !== undefined && role !== 'viewer' && unifiedNotebook(n.id)?.myRole !== 'view';
  };
  /** Rename: the open notebook in place, in the header; any other in a dialog that names it (nothing is switched). */
  const rename = async (n: Notebook) => {
    if (n.id === nb?.id) return p.setEditing(n.id);
    const name = (await promptDialog({ title: t('notebooks.renameTitle', { name: n.name }), label: t('notebooks.renameName'), initial: n.name, confirmLabel: t('notebooks.renameConfirm') }))?.trim();
    if (name && name !== n.name) patch(`/notebooks/${n.id}`, { name }).catch(errorToast);
  };
  const menu = useContextMenu(() =>
    targetNb ? (
      // A click closes the list, as the pointer does; keyboard selection would leave it open over the dialog.
      <div key={targetNb.id} onClickCapture={() => closeList.current()}>
        <NotebookMenu
          nb={targetNb}
          canEdit={canEditNb(targetNb)}
          isMine={targetNb.id === nb?.id ? isMine : targetNb.createdBy === me}
          isAdmin={isAdmin}
          onRename={() => void rename(targetNb)}
        />
      </div>
    ) : null,
  );
  /**
   * Right-click / long-press for the header (`null`) or a dropdown row. The dropdown and the menu are portals, so their
   * events also reach the header through React: it only takes those from its own elements.
   */
  const menuBind = (id: string | null): HTMLAttributes<HTMLDivElement> => {
    const own = (e: React.SyntheticEvent) => e.currentTarget.contains(e.target as Node);
    return {
      ...menu.bind,
      // Else the first tap on an item after a long-press counts as the press being released, and does nothing.
      onClickCapture: (e) => {
        if (own(e)) menu.bind.onClickCapture(e);
      },
      onContextMenu: (e) => {
        if (!own(e)) return;
        setTarget(id);
        menu.bind.onContextMenu(e);
      },
      onTouchStart: (e) => {
        if (!own(e)) return;
        e.stopPropagation();
        setTarget(id);
        menu.bind.onTouchStart(e);
      },
    };
  };
  const item = (n: Notebook) => (
    <div
      key={n.id}
      className={`nb-option ${dropClass(`pick-${n.id}`, drop)}`}
      {...menuBind(n.id)}
      {...dragProps('notebook', n.id, p.canEdit)}
      {...(p.canEdit
        ? dropProps('notebook', `pick-${n.id}`, (where) => {
            const drag = useDnd.getState().drag;
            if (drag?.kind === 'notebook') void moveNotebook(drag.id, n.id, where === 'inside' ? 'after' : where);
          })
        : {})}
    >
      <MenuItem
        icon={<NotebookGlyph color={n.color} name={n.name} />}
        checked={n.id === nb?.id}
        hint={n.visibility === 'private' ? <Lock size={12} aria-label="Private notebook" /> : undefined}
        onSelect={() => {
          if (!isMobile) return void navigate(notebookTarget(p.wsId, n.id));
          ui.setSidebar(false);
          navigate(notebookScreen(p.wsId, n.id));
        }}
      >
        {n.name}
      </MenuItem>
    </div>
  );
  return (
    <div className="sb-row nb-row nb-picker" data-node={nb?.id} {...(nb ? menuBind(null) : {})}>
      {nb && p.editing === nb.id ? (
        <RenameInput
          value={nb.name}
          onDone={(v) => {
            p.setEditing(null);
            if (v) patch(`/notebooks/${nb.id}`, { name: v }).catch(errorToast);
          }}
        />
      ) : (
        <Dropdown
          buttonClass="nb-picker-btn"
          title="Switch notebook"
          nameFromContent
          className="nb-picker-pop"
          trigger={
            <>
              {nb ? (
                <NotebookGlyph color={nb.color} name={nb.name} size={22} />
              ) : (
                <BookPlus size={16} className="muted" />
              )}
              <span className="truncate sb-label">{nb?.name ?? 'Notebooks'}</span>
              {(unified ? !!unifiedNotebook(nb?.id)?.onlyMe : nb?.visibility === 'private') && (
                <Lock size={12} className="muted" aria-label={unified ? 'Only you' : 'Private notebook'} />
              )}
              <ChevronDown size={14} className="muted nb-picker-chev" />
            </>
          }
        >
          {(close) => (
            (closeList.current = close),
            <div className="menu nb-menu" role="menu">
              {unified ? (
                <>
                  <NotebookGroups currentNbId={nb?.id ?? null} canDrag={p.canEdit} onClose={close} rowProps={menuBind} />
                  {sharedPages > 0 && (
                    <div className="nb-shared-label">
                      <MenuLabel>Shared with me</MenuLabel>
                    </div>
                  )}
                  <SharedWithMe wsId={p.wsId} heading={false} onOpen={close} />
                  {/* Workspaces are easy to find from here: Settings → Workspaces (the list). */}
                  <MenuSeparator />
                  <MenuItem icon={<Building2 size={15} />} onSelect={() => navigate(workspacesUrl(p.wsId))}>
                    {t('notebooks.manageWorkspaces')}
                  </MenuItem>
                </>
              ) : (
                <>
                  {mine.length > 0 && <MenuLabel>My notebooks</MenuLabel>}
                  {mine.map(item)}
                  {(shared.length > 0 || sharedPages > 0) && <MenuLabel>Shared with me</MenuLabel>}
                  {shared.map(item)}
                  <SharedWithMe wsId={p.wsId} heading={false} onOpen={close} />
                  {p.canEdit && (
                    <>
                      <MenuSeparator />
                      <MenuItem icon={<BookPlus size={15} />} onSelect={openNewNotebook}>
                        New notebook
                      </MenuItem>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </Dropdown>
      )}
      {nb && (
        <div className="sb-row-actions always" onClick={(e) => e.stopPropagation()}>
          <RowMenuButton
            label="Notebook options"
            openAt={(x, y) => {
              setTarget(null);
              menu.openAt(x, y);
            }}
          />
        </div>
      )}
      {menu.menu}
    </div>
  );
}

const SORTS: [PageSort, string][] = [
  ['manual', 'Manual order'],
  ['title', 'Title'],
  ['updated', 'Last edited'],
];

export function sortPages(pages: PageMeta[], sort: PageSort): PageMeta[] {
  const out = [...pages];
  if (sort === 'title') return out.sort((a, b) => (a.title || 'Untitled').localeCompare(b.title || 'Untitled'));
  if (sort === 'updated') return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out.sort(byPos);
}

/** Panel 2: the pages of the selected section. */
export function PagesPanel({ sectionId, ...p }: NodeProps & { sectionId: string | null }) {
  const tree = useStore((s) => s.tree);
  const sort = useSidebar((s) => s.pageSort);
  const drop = useDnd((s) => s.drop);
  const section = tree.sections.find((s) => s.id === sectionId);
  const pages = section ? sortPages(tree.pages.filter((pg) => pg.sectionId === section.id), sort) : [];
  return (
    <>
      <div className="panel-head">
        {section && <span className="sec-tab" style={{ background: section.color }} />}
        <h2 className="panel-title truncate">{section?.name ?? 'Pages'}</h2>
        {section && (
          <div className="panel-actions">
            <Dropdown buttonClass="btn-ghost icon-btn sm" title="Sort pages" placement="bottom-end" trigger={<ArrowDownUp size={15} />}>
              <div className="menu" role="menu">
                {SORTS.map(([id, label]) => (
                  <MenuItem key={id} checked={sort === id} onSelect={() => sidebar.setPageSort(id)}>
                    {label}
                  </MenuItem>
                ))}
              </div>
            </Dropdown>
            {p.canEdit && (
              <>
                <IconButton label="New page" size="sm" onClick={() => p.createPage(section.id)}>
                  <FilePlus size={15} />
                </IconButton>
              </>
            )}
          </div>
        )}
      </div>
      <div
        className={`sb-scroll pages-list ${section ? dropClass(`pages-${section.id}`, drop) : ''}`}
        onKeyDown={treeKeys}
        {...(section && p.canEdit ? dropProps('section', `pages-${section.id}`, () => {
          const drag = useDnd.getState().drag;
          if (drag?.kind === 'page' || drag?.kind === 'favorite') void dropPages(drag, section.id, null, 'inside');
        }) : {})}
      >
        <div role="tree" aria-label="Pages">
          {pages.map((pg) => (
            <PageRow key={pg.id} page={pg} draggable={sort === 'manual'} {...p} />
          ))}
        </div>
        {section && !pages.length && (
          <div className="panel-empty">
            <p className="muted small">No pages in this section yet.</p>
            {p.canEdit && (
              <div className="panel-empty-actions">
                <button className="btn btn-secondary btn-sm" onClick={() => p.createPage(section.id)}>
                  <Plus size={14} /> New page
                </button>
              </div>
            )}
          </div>
        )}
        {!section && <p className="muted small panel-empty">Choose a section to see its pages.</p>}
      </div>
    </>
  );
}

/** Does this section, or any section under it, have pages? */
export function subtreeHasPages(tree: Tree, sectionId: string): boolean {
  if (tree.pages.some((pg) => pg.sectionId === sectionId)) return true;
  return tree.sections.some((s) => s.parentId === sectionId && subtreeHasPages(tree, s.id));
}

export function Group({ id, title, icon, action, children, dropTarget, hidden, defaultClosed }: { id: string; title: string; icon?: ReactNode; action?: ReactNode; children: ReactNode; dropTarget?: boolean; hidden?: boolean; defaultClosed?: boolean }) {
  const closed = useSidebar((s) => s.collapsed[id] ?? !!defaultClosed);
  const drop = useDnd((s) => s.drop);
  const drag = useDnd((s) => s.drag);
  // A hidden drop heading appears for page drags only, and only after dragstart has returned: adding it above the
  // dragged row during dragstart makes Chromium cancel the drag on the spot.
  const pageDrag = useAfterTick(drag?.kind === 'page');
  if (hidden && !(dropTarget && pageDrag)) return null;
  // Dropped on the heading, a page is pinned at the end; one that is pinned already stays pinned (a toggle would unpin it).
  const dp = dropTarget ? dropProps('favorites', id, () => drag && sidebar.moveFavorite(drag.id, Infinity)) : {};
  return (
    <div className="sb-group">
      <div className={`sb-heading ${dropClass(id, drop)}`} {...dp}>
        <button type="button" className="sb-heading-btn" aria-expanded={!closed} onClick={() => sidebar.toggleNode(id, !closed)}>
          {icon}
          <span>{title}</span>
          <ChevronDown size={12} className={`sb-heading-chev ${closed ? 'is-closed' : ''}`} />
        </button>
        {action}
      </div>
      {!closed && children}
    </div>
  );
}

/** `on`, one tick late when it turns true; false at once. */
function useAfterTick(on: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLate(true), 0);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [on]);
  return on && late;
}

function TreeSkeleton() {
  return (
    <div className="sb-skeleton" aria-hidden="true">
      {[70, 55, 62, 48].map((w, i) => (
        <div key={i} className="sb-skeleton-row" style={{ paddingLeft: i === 0 ? 8 : 28 }}>
          <span className="skeleton" style={{ width: 14, height: 14 }} />
          <span className="skeleton" style={{ width: `${w}%`, height: 10 }} />
        </div>
      ))}
    </div>
  );
}

