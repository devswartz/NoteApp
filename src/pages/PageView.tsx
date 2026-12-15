import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type TouchEvent as ReactTouchEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Editor } from '@tiptap/react';
import { ChevronRight, CircleCheck, MoreHorizontal, Trash2, CloudOff, Check, Loader, FolderInput, ListTodo, MessageSquare, Copy, SmilePlus, FileText, History, FileDown, FileUp, Printer, LayoutTemplate, Undo2, Redo2 } from 'lucide-react';
import type * as Y from 'yjs';
import { pageUndoFor } from '../editor/pageUndo.ts';
import { api, get, patch, post, ApiError } from '../api.ts';
import { errorToast, loadTree, toast, useStore } from '../store.ts';
import { moveToTrash } from '../lib/trash.ts';
import { PresenceStack } from '../editor/collabPresence.tsx';
import { useFollow } from '../editor/collabFollow.ts';
import type { Awareness } from 'y-protocols/awareness';
import { CommentHighlights, CommentsPanel } from '../editor/collabCommentsPanel.tsx';
import { focusThread, loadComments, useComments } from '../editor/collabComments.ts';
import type { PresenceUser, SaveState, SyncStatus } from '../editor/NoteEditor.tsx';
import { CanvasEditor } from '../editor/CanvasEditor.tsx';
import { NoteBulkBar } from '../editor/NoteBulkBar.tsx';
import { TaskMenuItems } from '../editor/TaskMenu.tsx';
import { syncHideDone, useHideDone } from '../editor/hideDoneTasks.ts';
import { useActiveEditor } from '../editor/activeEditor.ts';
import { copyTasks, cutTasks } from '../store/taskClipboard.ts';
import { IconPicker } from '../editor/IconPicker.tsx';
import { TemplatePicker } from '../editor/TemplatePicker.tsx';
import { saveAsTemplate } from '../editor/userTemplates.ts';
import { fillPendingTemplate } from '../editor/defaultTemplates.ts';
import { VersionHistory } from '../editor/VersionHistory.tsx';
import { exportMarkdown, exportPdf, importMarkdown, importMarkdownFiles, printPage, printSelectionOnly, takePendingImport } from '../editor/exportPage.ts';
import { usePrintSelection } from '../editor/boxSelection.ts';
import { Outline } from '../editor/Outline.tsx';
import { importPdfAsPage } from '../printout/importPdf.ts';
import { installPrintHandlers, printPageColour, setPrintPageColour } from '../print/print.ts';
import { setRibbonPage, usePageSettings, useRibbon } from '../editor/ribbonState.ts';
import { Dropdown, MenuItem, MenuSeparator, useIsMobile } from '../components/ui.tsx';
import { TaskRow } from '../components/TaskRow.tsx';
import { relativeTime } from '../lib/format.ts';
import { sortTasks } from '../lib/taskViews.ts';
import { platform } from '../platform/index.ts';
import { ENTER, MOD, keyLabel } from '../components/ui.tsx';
import { setPagePanel, syncPagePanel, usePagePanel, type PagePanel } from '../store/ui.ts';
import { PageShareDialogHost, openPageShareDialog } from '../components/sharing/PageShareDialog.tsx';
import { loadSharedPageTasks, patchSharedPage, useShared } from '../components/sharing/sharedPages.ts';
import type { PageMeta } from '../../shared/types.ts';
import { RequestAccessButton } from '../components/sharing/RequestAccess.tsx';
import { sectionPathLabel, sectionsInOrder } from '../../shared/sections.ts';
import { TemplateDialogHost, templateDialog } from '../editor/TemplateDialog.tsx';
import { setTasksAllowed } from '../editor/taskGate.ts';
import type { CanvasHandle } from '../editor/canvasDoc.ts';
import { Lock, LockOpen, UserPlus, Users } from 'lucide-react';
import { LockScreen, lockPageFlow, removeLockFlow } from '../components/LockedNotes.tsx';
import { lockNow, useLockedNotes } from '../lib/lockedNotes.ts';
import { markNoCache } from '../lib/pageCache.ts';

/** GET /pages/:id. viaPageShare: opened through a page share (#98), so it isn't in the tree. */
interface PageInfo {
  page: PageMeta;
  workspaceId: string;
  canEdit: boolean;
  canManage: boolean;
  canShare: boolean;
  viaPageShare: boolean;
  /** In the Trash: opened read-only by someone who can restore it. */
  trashed?: boolean;
  member: boolean;
  /** Just made from a template that this (creating) client still has to fill in (defaultTemplates.ts). */
  pendingTemplate?: boolean;
  /** Locked by the caller (server/locks.ts); `open`: this sign-in has it unlocked. */
  locked?: boolean;
  open?: boolean;
  /** May lock it (only a page nobody else can see); else `lockHint` says why not. */
  canLock?: boolean;
  lockHint?: string | null;
}

export function PageView() {
  const { wsId, pageId } = useParams() as { wsId: string; pageId: string };
  const user = useStore((s) => s.user!);
  const treeMeta = useStore((s) => s.tree.pages.find((p) => p.id === pageId));
  // undefined while loading, null when it failed (offline, or no access).
  const [infoRaw, setInfo] = useState<PageInfo | null | undefined>(undefined);
  // What was fetched belongs to ONE page. On the first render after the route changes, `infoRaw` is still the previous page's: never
  // show or act on another page's data (its title, icon, rights) as this page's. (A shared page isn't in the tree, so the
  // fallback to `info.page` below used to hand the new page the old shared page's title.)
  const info = infoRaw && infoRaw.page.id === pageId ? infoRaw : infoRaw === null ? null : undefined;
  const [gone, setGone] = useState(false);
  const [reload, setReload] = useState(0); // bumped after a restore so the page is fetched again, editable
  const shareKey = useShared((s) => {
    const sp = s.pages.find((x) => x.id === pageId);
    return sp ? `${sp.canEdit}` : '-';
  });
  const meta = treeMeta ?? (info?.viaPageShare || info?.trashed ? info.page : undefined);
  const section = useStore((s) => s.tree.sections.find((x) => x.id === meta?.sectionId));
  // "Section › Subsection" for the breadcrumb (a string, so the selector stays stable).
  const sectionPath = useStore((s) => (meta?.sectionId ? sectionPathLabel(s.tree, meta.sectionId) : ''));
  const notebook = useStore((s) => s.tree.notebooks.find((x) => x.id === section?.notebookId));
  const treeLoaded = useStore((s) => s.treeLoaded);
  const updatedBy = useStore((s) => s.members.find((m) => m.id === meta?.updatedBy));
  const [canEditFor, setCanEditFor] = useState<{ id: string; v: boolean } | null>(null);
  const canEdit = canEditFor && canEditFor.id === pageId ? canEditFor.v : null; // (the previous page's rights are not this page's)
  const setCanEdit = (v: boolean | null, id = pageId) => setCanEditFor(v === null ? null : { id, v });
  const [status, setStatus] = useState<SyncStatus>('connecting');
  const [save, setSave] = useState<SaveState>('saved');
  const [synced, setSynced] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    setSynced(false);
    setHistoryOpen(false);
  }, [pageId]);
  const [presence, setPresence] = useState<PresenceUser[]>([]);
  // Every page is a canvas of text boxes (docs/PLAN_CANVAS.md). The editor the page chrome acts
  // on is the box last focused (or the first to mount), tagged with its page.
  const [ready, setReady] = useState<{ e: Editor; pageId: string } | null>(null);
  const editor = ready && ready.pageId === pageId && !ready.e.isDestroyed ? ready.e : null;
  const [canvasHandle, setCanvasHandle] = useState<CanvasHandle | null>(null);
  const canvas = canvasHandle?.pageId === pageId ? canvasHandle : null;
  const isMobile = useIsMobile();
  const hideDone = useHideDone(pageId);
  useEffect(syncHideDone, []); // the shell's storage is ready now (see syncRibbonPrefs)
  // Tasks / comments panel (#99): never opens by itself. Desktop restores the
  // last choice on this device; phones always open a page as just the note.
  const storedPanel = usePagePanel((s) => s.panel);
  const [phonePanel, setPhonePanel] = useState<PagePanel>(null);
  useEffect(() => {
    syncPagePanel(); // the shell's storage may have been swapped in after the store loaded
    setPhonePanel(null);
  }, [pageId]);
  const panel = isMobile ? phonePanel : storedPanel;
  const showPanel = useCallback(
    (p: PagePanel) => {
      setPagePanel(p);
      setPhonePanel(p);
    },
    [],
  );
  const togglePanel = (p: Exclude<PagePanel, null>) => showPanel(panel === p ? null : p);
  const ownOpen = useStore((s) => Object.values(s.tasks).filter((t) => t.pageId === pageId && t.status === 'open').length);
  // Plus tasks on a page shared from another workspace (#98), which live in their own store.
  const sharedOpen = useShared((s) => Object.values(s.tasks).filter((t) => t.pageId === pageId && t.status === 'open' && !useStore.getState().tasks[t.id]).length);
  const openTasks = ownOpen + sharedOpen;
  const openThreads = useComments((s) => (s.pageId === pageId ? s.threads.filter((t) => !t.resolvedAt).length : 0));
  // Highlights need the threads even while the panel is closed.
  const unlocked = useLockedNotes((s) => s.unlocked);
  const isLocked = !!(treeMeta?.locked ?? info?.locked);
  const metaKnown = !!treeMeta || info !== undefined; // (whether it is locked isn't known before)
  useEffect(() => {
    if (!metaKnown || (isLocked && !unlocked)) return; // a locked page's comments wait for the unlock
    void loadComments(pageId);
  }, [pageId, metaKnown, isLocked, unlocked]);
  // Starting a comment (or clicking a highlighted one) opens Comments so the composer/thread is visible.
  const commentPending = useComments((s) => !!s.pending || !!s.activeId);
  useEffect(() => {
    if (commentPending) setPhonePanel('comments');
    if (commentPending && usePagePanel.getState().panel !== 'comments') setPagePanel('comments');
  }, [commentPending]);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  // Re-checked when your role changes (a live `workspaces` event reloads it), so a member
  // demoted to viewer goes read-only without a reload (BUG-2b).
  const role = useStore((s) => s.workspaces.find((w) => w.id === wsId)?.role);
  useEffect(() => {
    setCanEdit(null);
    setInfo(undefined);
    setGone(false);
  }, [pageId]);
  useEffect(() => {
    let cancelled = false;
    // Remember edit rights so a page opened offline stays editable (changes sync on reconnect).
    const key = `noteapp.canEdit.${user.id}.${pageId}`;
    get<PageInfo>(`/pages/${pageId}`)
      .then((r) => {
        platform.kv.set(key, r.canEdit ? '1' : '0');
        if (cancelled) return;
        // Its notebook moved to another of your workspaces ("Move to workspace…"): an old link follows it there.
        if (!r.viaPageShare && r.workspaceId && r.workspaceId !== wsId && useStore.getState().workspaces.some((w) => w.id === r.workspaceId)) {
          navigate(`/w/${r.workspaceId}/p/${pageId}${window.location.search}`, { replace: true });
          return;
        }
        // Whoever may edit the page may add tasks to it, through a page share too (#98 follow-up).
        setTasksAllowed(pageId, r.canEdit);
        setCanEdit(r.canEdit, pageId);
        setInfo(r);
        // A page shared from another workspace: its tasks aren't in this workspace's store (#98).
        if (r.viaPageShare && r.workspaceId !== wsId) loadSharedPageTasks(pageId).catch(() => {});
      })
      .catch((e) => {
        if (cancelled) return;
        setInfo(null);
        if (e instanceof ApiError && e.status === 404) setGone(true); // e.g. a page share was revoked
        else setCanEdit(platform.kv.get(key) === '1', pageId);
      });
    platform.kv.set(`noteapp.lastPage.${wsId}`, pageId);
    return () => {
      cancelled = true;
    };
  }, [pageId, wsId, role, shareKey, reload, navigate]);

  // Deep link to a comment thread (?thread=id, from a mention push or the bell): open Comments on it once loaded.
  const threadParam = params.get('thread');
  const commentsLoaded = useComments((s) => s.pageId === pageId && s.loaded);
  useEffect(() => {
    if (!threadParam || !commentsLoaded) return;
    if (useComments.getState().threads.some((t) => t.id === threadParam)) focusThread(threadParam);
    const next = new URLSearchParams(params);
    next.delete('thread');
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadParam, commentsLoaded]);

  // Deep link to a task inside the note (?task=id): scroll to it and flash.
  const focusTask = params.get('task');
  useEffect(() => {
    if (!focusTask || !editor) return;
    let tries = 0;
    const iv = setInterval(() => {
      const el = document.querySelector(`.task-ref[data-task-id="${focusTask}"]`);
      if (el || ++tries > 30) {
        clearInterval(iv);
        if (el) {
          // The task may be in any box (all are mounted for the link). Long boxes skip rendering
          // off-screen blocks (estimated heights) and boxes measure themselves as they mount, so
          // one smooth scroll can miss: jump, then re-jump each frame until it stays put.
          let frames = 0;
          let still = 0;
          let last = NaN;
          const settle = () => {
            el.scrollIntoView({ block: 'center' });
            const top = Math.round(el.getBoundingClientRect().top);
            still = top === last ? still + 1 : 0;
            last = top;
            if (still < 5 && ++frames < 90) requestAnimationFrame(settle);
          };
          settle();
          el.classList.add('flash');
          setTimeout(() => el.classList.remove('flash'), 1800);
        }
        params.delete('task');
        setParams(params, { replace: true });
      }
    }, 150);
    return () => clearInterval(iv);
  }, [focusTask, editor]); // eslint-disable-line react-hooks/exhaustive-deps

  const onReady = useCallback((e: Editor) => setReady({ e, pageId }), [pageId]);
  // Follow a collaborator: click their avatar and their cursor stays in view (./editor/collabFollow.ts).
  const [awareness, setAwareness] = useState<Awareness | null>(null);
  const [article, setArticle] = useState<HTMLElement | null>(null);
  const follow = useFollow(awareness, article);
  const followed = presence.find((p) => p.id === follow.id);
  // The ribbon's Page and View groups act on this page while it is open.
  useEffect(() => {
    if (!canvas || canEdit === null) return;
    setRibbonPage({ pageId, doc: canvas.doc, canEdit });
    return () => setRibbonPage(null);
  }, [canvas, canEdit, pageId]);
  // Printing from the browser's own menu prints this page laid out for paper, not the app.
  useEffect(() => installPrintHandlers(), []);
  // Markdown picked from the Notes ribbon's Import before this page existed.
  useEffect(() => {
    if (!canvas || !canEdit) return;
    const files = takePendingImport(pageId);
    if (files) void importMarkdownFiles(canvas, pageId, files);
  }, [canvas, canEdit, pageId]);
  // A page made from the section's default template (or New page from template): fill it once.
  // The template picker waits until that's done (it would flash up on the still-empty page).
  const [filled, setFilled] = useState<string | null>(null);
  const pendingTemplate = !!info?.pendingTemplate && info.page.id === pageId && filled !== pageId;
  useEffect(() => {
    if (pendingTemplate && canvas && canEdit && synced) void fillPendingTemplate(canvas, pageId).finally(() => setFilled(pageId));
  }, [pendingTemplate, canvas, canEdit, synced, pageId]);
  // A locked page (src/lib/lockedNotes.ts) shows its lock screen until this sign-in unlocks; relocking shows it again.
  useEffect(() => {
    if (isLocked) setReload((n) => n + 1);
  }, [unlocked]); // eslint-disable-line react-hooks/exhaustive-deps
  // Someone locked this page (src/lib/pageCache.ts dropped its offline copy): close the editor at once. Its owner gets
  // it back (lock screen, or the editor if unlocked) as soon as the tree says it is theirs and locked.
  const [kicked, setKicked] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === pageId) {
        setKicked(pageId);
        setReload((n) => n + 1);
      }
    };
    window.addEventListener('noteapp:page-locked', on);
    return () => window.removeEventListener('noteapp:page-locked', on);
  }, [pageId]);
  if (isLocked) markNoCache(pageId, true); // never in the offline cache
  const settings = usePageSettings(canvas?.doc);
  const outlineHidden = useRibbon((r) => r.outlineHidden);
  const rules = useRuleArea(settings.rules !== 'none' ? scroller : null, article);

  if ((treeLoaded && !meta && info !== undefined) || (gone && !treeMeta) || (kicked === pageId && !isLocked)) {
    return (
      <div className="empty-page">
        <h2>Page not found</h2>
        <p className="muted">It may have been deleted, moved to a private notebook, or you don't have access.</p>
        <div className="empty-page-actions">
          {/* A page in a notebook of your workspace that isn't shared with you: ask its managers (404 for anything else). */}
          {kicked !== pageId && <RequestAccessButton pageId={pageId} variant="primary" />}
          <button className="btn btn-secondary" onClick={() => navigate(`/w/${wsId}/tasks/today`)}>
            Go to Today
          </button>
        </div>
      </div>
    );
  }
  if (!meta || canEdit === null) return <div className="page-loading" />;
  if (isLocked && !(info?.open && unlocked)) return <LockScreen key={`lock-${pageId}`} title={meta.title} onUnlocked={() => setReload((n) => n + 1)} />;
  const editorProps = {
    pageId,
    // Uploads go to the page's own workspace (a page shared from another one, #98).
    workspaceId: info?.workspaceId ?? wsId,
    user,
    canEdit,
    onStatus: setStatus,
    onSave: setSave,
    onServerSynced: () => setSynced(true),
    onPresence: setPresence,
    onReady,
    onAwareness: setAwareness,
  };

  return (
    <div className={`page-layout ${panel && !isMobile ? 'with-panel' : ''}`}>
      <div
        className={`page-scroll ${settings.rules === 'none' ? '' : 'has-rules'} ${hideDone ? 'hide-done-tasks' : ''}`}
        ref={setScroller}
        data-page-color={settings.color === 'none' ? undefined : settings.color}
        data-rules={settings.rules === 'none' ? undefined : settings.rules}
      >
        {canvas && !isMobile && !outlineHidden && <Outline canvas={canvas} scroller={scroller} />}
        {/* Rule lines / grid: across the whole page width, from the canvas down, behind the boxes. */}
        {settings.rules !== 'none' && rules && (
          <div className="page-rules" aria-hidden style={{ top: rules.top, height: rules.height, backgroundPosition: `${rules.left}px var(--rule-inset)` }} />
        )}
        <header className="page-topbar">
          <div className="crumbs">
            {notebook ? (
              <>
                <span className="crumb">
                  <span className="dot" style={{ background: notebook.color }} />
                  {notebook.name}
                </span>
                <ChevronRight size={14} className="muted" />
                {section && <span className="crumb">{sectionPath || section.name}</span>}
              </>
            ) : (
              info?.viaPageShare && (
                <span className="crumb">
                  <Users size={13} /> Shared with me
                </span>
              )
            )}
          </div>
          <div className="topbar-right">
            <PresenceStack users={presence} following={follow.id} onFollow={follow.start} />
            {canvas && canEdit && <PhoneHistory doc={canvas.doc} />}
            <SaveIndicator status={status} save={save} />
            {!canEdit && <span className="chip">View only</span>}
            <button
              className={`btn-ghost icon-btn panel-toggle ${panel === 'tasks' ? 'is-active' : ''}`}
              title="Tasks on this page"
              aria-pressed={panel === 'tasks'}
              onClick={() => togglePanel('tasks')}
            >
              <ListTodo size={18} aria-hidden />
              {/* The name comes from the content so it contains the visible count (axe: label-content-name-mismatch). */}
              <span className="sr-only">Tasks on this page</span>
              {openTasks > 0 && <PanelBadge n={openTasks} />}
            </button>
            <button
              className={`btn-ghost icon-btn panel-toggle ${panel === 'comments' ? 'is-active' : ''}`}
              title="Comments"
              aria-pressed={panel === 'comments'}
              onClick={() => togglePanel('comments')}
            >
              <MessageSquare size={18} aria-hidden />
              <span className="sr-only">Comments</span>
              {openThreads > 0 && <PanelBadge n={openThreads} />}
            </button>
            {info?.canShare && (
              <button className="btn btn-secondary btn-sm page-share-btn" onClick={() => openPageShareDialog(pageId, meta.title)}>
                <UserPlus size={14} /> Share
              </button>
            )}
            {(canEdit || info?.canShare || isMobile) && (
              <PageMenu
                pageId={pageId}
                wsId={wsId}
                editor={editor}
                onHistory={() => setHistoryOpen(true)}
                canvas={canvas}
                canManage={info ? info.canManage : !!treeMeta}
                canShare={!!info?.canShare}
                canEdit={canEdit}
                title={meta.title}
                locked={isLocked}
                canLock={!!info?.canLock}
                lockHint={info?.lockHint ?? null}
                tasksOnly={!canEdit && !info?.canShare}
              />
            )}
          </div>
        </header>
        {info?.trashed && (
          <div className="trash-banner" role="status">
            <Trash2 size={15} /> This page is in the Trash. It is read-only until you restore it.
            <button
              className="btn btn-secondary"
              onClick={() =>
                post<{ movedTo: string }>(`/trash/page/${pageId}/restore`)
                  .then((r) => {
                    if (r.movedTo) toast(`Restored to ${r.movedTo}`);
                    setReload((n) => n + 1);
                  })
                  .catch(errorToast)
              }
            >
              Restore
            </button>
          </div>
        )}
        {followed && (
          <div className="follow-banner" role="status" style={{ ['--ring' as string]: followed.color }}>
            Following {followed.name} · scroll, click or Esc to stop
          </div>
        )}
        <article className="page-article is-canvas" ref={setArticle}>
          <PageIcon pageId={pageId} icon={meta.icon} canEdit={canEdit} />
          <TitleInput key={`title-${pageId}`} pageId={pageId} initial={meta.title} canEdit={canEdit} onEnter={() => editor?.commands.focus('start')} />
          <div className="page-sub muted small">
            Edited {relativeTime(meta.updatedAt)}
            {updatedBy ? ` by ${updatedBy.id === user.id ? 'you' : updatedBy.name}` : ''}
          </div>
          <CanvasEditor
            key={`canvas-${pageId}`}
            {...editorProps}
            mountAll={!!focusTask}
            onCanvas={setCanvasHandle}
            autoFocus={!!meta.title}
            blankSlot={canEdit && synced && canvas && !pendingTemplate ? <TemplatePicker key={`c-${pageId}`} canvas={canvas} pageId={pageId} /> : null}
          />
          <Backlinks pageId={pageId} wsId={wsId} />
        </article>
      </div>
      <VersionHistory
        pageId={pageId}
        canvas={canvas}
        canvasEditable={!!canEdit}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        othersEditing={presence.length}
      />
      <CommentHighlights />
      <NoteBulkBar pageId={pageId} canEdit={!!canEdit} />
      <PageShareDialogHost />
      <TemplateDialogHost />
      {panel && <PageSidePanel pageId={pageId} tab={panel} onTab={showPanel} canComment={!!canEdit} onClose={() => showPanel(null)} mobile={isMobile} />}
    </div>
  );
}

/**
 * Where rule lines go, in the scroller's content coordinates: from the top of the canvas
 * surface (the grid's origin: boxes sit on whole units from there, see canvas.css) to the
 * bottom of the article; `left` puts the grid's columns on the surface's left edge.
 * Re-measured as the page reflows.
 */
function useRuleArea(scroller: HTMLElement | null, article: HTMLElement | null) {
  const [area, setArea] = useState<{ top: number; left: number; height: number } | null>(null);
  useEffect(() => {
    if (!scroller || !article) {
      setArea(null);
      return;
    }
    const measure = () => {
      const surface = article.querySelector('.canvas-surface');
      if (!surface) return;
      const sr = scroller.getBoundingClientRect();
      const base = sr.top - scroller.scrollTop;
      const s = surface.getBoundingClientRect();
      const top = s.top - base;
      const left = s.left - sr.left;
      const height = Math.max(0, Math.round(article.getBoundingClientRect().bottom - base - top));
      setArea((a) => (a && a.top === top && a.left === left && a.height === height ? a : { top, left, height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(article);
    const surface = article.querySelector('.canvas-surface');
    if (surface) ro.observe(surface);
    return () => ro.disconnect();
  }, [scroller, article]);
  return area;
}

/**
 * Undo / Redo for phones, which have no ribbon (CSS shows these only at phone widths). They act on the page's
 * history (pageUndo.ts), like the ribbon's: the most recent change, whichever box it was in. Pressing them keeps
 * the keyboard and the selection where they are (mousedown is prevented).
 */
function PhoneHistory({ doc }: { doc: Y.Doc }) {
  const page = pageUndoFor(doc);
  useSyncExternalStore(page.subscribe, page.getVersion);
  const keep = (e: { preventDefault(): void }) => e.preventDefault();
  return (
    <span className="phone-history">
      <button type="button" className="btn-ghost icon-btn" aria-label="Undo" title="Undo" disabled={!page.canUndo()} onMouseDown={keep} onClick={() => void page.undo()}>
        <Undo2 size={18} aria-hidden />
      </button>
      <button type="button" className="btn-ghost icon-btn" aria-label="Redo" title="Redo" disabled={!page.canRedo()} onMouseDown={keep} onClick={() => void page.redo()}>
        <Redo2 size={18} aria-hidden />
      </button>
    </span>
  );
}

/** "Saved" / "Saving…" / "Offline": everything typed is in IndexedDB at once and on the server shortly after. */
function SaveIndicator({ status, save }: { status: SyncStatus; save: SaveState }) {
  const offline = status !== 'live' || save === 'offline';
  const state = status === 'connecting' ? 'connecting' : offline ? 'offline' : save;
  const label = { connecting: 'Connecting…', offline: 'Offline', saving: 'Saving…', saved: 'Saved' }[state];
  const title = {
    connecting: 'Connecting to the server…',
    offline: 'Offline. Your edits are saved on this device and will sync when you reconnect.',
    saving: 'Saving your latest changes…',
    saved: 'All changes saved and syncing live.',
  }[state];
  const icon = state === 'offline' ? <CloudOff size={14} /> : state === 'saved' ? <Check size={14} /> : <Loader size={14} className="spin" />;
  return (
    <span className={`sync sync-${status} save-${state}`} title={title} role="status" aria-live="polite">
      {icon}
      <span className="sync-label">{label}</span>
    </span>
  );
}

function setPageIcon(pageId: string, icon: string | null) {
  const was = useStore.getState().tree.pages.find((p) => p.id === pageId)?.icon ?? null;
  useStore.setState((s) => ({ tree: { ...s.tree, pages: s.tree.pages.map((p) => (p.id === pageId ? { ...p, icon } : p)) } }));
  patch(`/pages/${pageId}`, { icon, ...(useStore.getState().tree.pages.some((p) => p.id === pageId) ? { iconWas: was } : {}) }).catch(errorToast);
}

function PageIcon({ pageId, icon, canEdit }: { pageId: string; icon: string | null; canEdit: boolean }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!icon && !canEdit) return null;
  return (
    <div className={`page-icon-row ${icon ? 'has-icon' : ''}`}>
      <button
        ref={anchor}
        type="button"
        className={icon ? 'page-icon' : 'btn-ghost btn-sm page-icon-add'}
        disabled={!canEdit}
        title={canEdit ? (icon ? 'Change icon' : 'Add icon') : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        {icon ?? (
          <>
            <SmilePlus size={15} /> Add icon
          </>
        )}
      </button>
      <IconPicker
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        hasIcon={!!icon}
        onPick={(e) => {
          setPageIcon(pageId, e);
          setOpen(false);
        }}
      />
    </div>
  );
}

function TitleInput({ pageId, initial, canEdit, onEnter }: { pageId: string; initial: string; canEdit: boolean; onEnter: () => void }) {
  const [title, setTitle] = useState(initial);
  const treeTitle = useStore((s) => s.tree.pages.find((p) => p.id === pageId)?.title);
  const sharedTitle = useShared((s) => s.pages.find((p) => p.id === pageId)?.title);
  const remote = treeTitle ?? sharedTitle ?? initial; // a shared page isn't in the tree (#98)
  const focused = useRef(false);
  // Typed here and not saved yet. A new page's title is focused, so without this a title set from
  // a template (or cleared by "Start blank") wouldn't show while the field has the caret.
  const typed = useRef(false);
  // This field belongs to the page it was made for, whatever props it later gets: a save always goes to that page.
  const owner = useRef(pageId);
  // The title this page is known to have on the server (after our own saves too): the save says what it expects to replace.
  const known = useRef(remote);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!focused.current || !typed.current) setTitle(remote);
    if (remote === title) typed.current = false;
    if (!typed.current) known.current = remote; // what the page has, unless we're mid-edit
  }, [remote]); // eslint-disable-line react-hooks/exhaustive-deps
  // Title saves are debounced while typing, but a pending save is never dropped: it's flushed
  // when the page changes or unmounts (navigating away) and when the tab is hidden or closed
  // (keepalive, so the request outlives the page). BUG-3.
  const pending = useRef<string | null>(null);
  const flush = useRef(() => {});
  flush.current = () => {
    const next = pending.current;
    if (next === null || owner.current !== pageId) return; // only what was typed here, only into this field's own page
    pending.current = null;
    const id = owner.current;
    const was = known.current;
    known.current = next;
    useStore.setState((s) => ({ tree: { ...s.tree, pages: s.tree.pages.map((p) => (p.id === id ? { ...p, title: next } : p)) } }));
    patchSharedPage(id, { title: next });
    // titleWas: the server refuses the write if the page's title is not what we believe it replaces (a stale or crossed client).
    api(`/pages/${id}`, { method: 'PATCH', json: { title: next, titleWas: was }, keepalive: true }).catch((e) => {
      known.current = was;
      errorToast(e);
      void loadTree(); // show what the page really has
    });
  };
  useEffect(() => {
    // A save is only ever started by typing: a field that merely differs from the store (a late refresh, a swapped value) writes nothing.
    if (title === remote || !typed.current) {
      pending.current = null;
      return;
    }
    pending.current = title;
    const t = setTimeout(() => flush.current(), 400);
    return () => clearTimeout(t);
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onHide = () => flush.current();
    const onVisibility = () => document.visibilityState === 'hidden' && flush.current();
    window.addEventListener('pagehide', onHide);
    window.addEventListener('beforeunload', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('beforeunload', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
      flush.current(); // unmount: the component is keyed by page id, so this also covers switching pages
    };
  }, []);
  useEffect(() => {
    // Auto-size and focus new, empty pages.
    if (ref.current) {
      ref.current.style.height = 'auto';
      ref.current.style.height = ref.current.scrollHeight + 'px';
    }
  }, [title]);
  useEffect(() => {
    if (!initial && canEdit) ref.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <textarea
      ref={ref}
      className="page-title"
      rows={1}
      value={title}
      placeholder="Untitled"
      readOnly={!canEdit}
      onFocus={() => (focused.current = true)}
      onBlur={() => (focused.current = false)}
      onChange={(e) => {
        typed.current = true;
        setTitle(e.target.value.replace(/\n/g, ''));
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault();
          onEnter();
        }
      }}
    />
  );
}

/** The page "⋯" menu. Its items are a separate component so they're only built while the menu is open. */
function PageMenu(props: PageMenuProps) {
  return (
    <Dropdown trigger={<MoreHorizontal size={18} />} buttonClass="btn-ghost icon-btn" title="Page options" placement="bottom-end" className="menu-scroll">
      {() => <PageMenuItems {...props} />}
    </Dropdown>
  );
}

type PageMenuProps = {
  pageId: string;
  wsId: string;
  editor: Editor | null;
  onHistory: () => void;
  /** Notebook-level edit: duplicate, template, move, copy, delete. Not for page-share-only access (#98). */
  canManage: boolean;
  canShare: boolean;
  canEdit: boolean;
  title: string;
  /** Whole-page actions (export, import, templates) act on the page's canvas. */
  canvas: CanvasHandle | null;
  /** Locked by the caller (and open on this sign-in). */
  locked?: boolean;
  canLock?: boolean;
  lockHint?: string | null;
  /** Phones, for someone who may only read the page: just the Tasks items. */
  tasksOnly?: boolean;
};

function PageMenuItems({ pageId, wsId, onHistory, canManage, canShare, canEdit, title, canvas, locked, canLock, lockHint, tasksOnly }: PageMenuProps) {
  const tree = useStore((s) => s.tree);
  // Phones have no ribbon: its Task menu is here, at the top (./editor/TaskMenu.tsx).
  const isMobile = useIsMobile();
  const active = useActiveEditor();
  const printable = usePrintSelection(pageId);
  const navigate = useNavigate();
  const current = tree.pages.find((p) => p.id === pageId);
  const [mode, setMode] = useState<'move' | 'copy'>('move');
  const sectionsOf = (notebookId: string) => sectionsInOrder(tree, notebookId).map((x) => x.section); // subsections after their parent
  const inPrivate = tree.notebooks.find((n) => n.id === tree.sections.find((s) => s.id === current?.sectionId)?.notebookId)?.visibility === 'private';
  /** "Save as template": a snapshot of the live editor content; the server copies the page's tasks (as new ones) and attachments. */
  const source = canvas;
  const saveTemplate = async () => {
    if (!source) return;
    const r = await templateDialog({
      title: 'Save page as template',
      name: current?.title || 'Untitled',
      confirmLabel: 'Save template',
      message: inPrivate
        ? 'This page is in a private notebook, so only you will see the template. Its tasks become new tasks each time it is used, and attachments are copied.'
        : 'Everyone in this workspace will be able to see and use this template. Its tasks become new tasks each time it is used (title, priority and subtasks only), and attachments are copied.',
    });
    if (!r) return;
    saveAsTemplate(source, pageId, r.name, current?.icon, r.sections)
      .then((t) =>
        toast(
          t.visibility === 'private'
            ? inPrivate
              ? 'Template saved (only you can see it)'
              : 'Template saved, but only you can see it: it includes private tasks or files'
            : 'Template saved for the workspace',
        ),
      )
      .catch(errorToast);
  };
  const run = (sectionId: string, label: string) => {
    if (mode === 'move') {
      if (current?.sectionId === sectionId) return;
      post(`/pages/${pageId}/move`, { sectionId })
        .then(() => toast(`Moved to ${label}`))
        .catch(errorToast);
    } else {
      post<{ id: string }>(`/pages/${pageId}/copy`, { sectionId })
        .then((r) => {
          toast(`Copied to ${label}`, { action: { label: 'Open', run: () => navigate(`/w/${wsId}/p/${r.id}`) } });
        })
        .catch(errorToast);
    }
  };
  return (
        <div className="menu page-menu">
          {isMobile && !locked && (
            <>
              <TaskMenuItems editor={active && !active.isDestroyed && active.isEditable ? active : null} pageId={pageId} canEdit={canEdit} heading={<div className="menu-group-title">Tasks</div>} />
              {!tasksOnly && <MenuSeparator />}
            </>
          )}
          {!tasksOnly && (
          <>
          {canShare && (
            <>
              <MenuItem icon={<UserPlus size={15} />} onSelect={() => openPageShareDialog(pageId, current?.title ?? title)}>
                Share…
              </MenuItem>
              <MenuSeparator />
            </>
          )}
          {canEdit && !locked && (
            <MenuItem icon={<Lock size={15} />} disabled={!canLock} note={canLock ? undefined : lockHint} onSelect={() => void lockPageFlow(pageId)}>
              Lock page
            </MenuItem>
          )}
          {locked && (
            <>
              <MenuItem icon={<Lock size={15} />} onSelect={() => void lockNow()}>
                Lock now
              </MenuItem>
              <MenuItem icon={<LockOpen size={15} />} onSelect={() => void removeLockFlow(pageId)}>
                Remove lock…
              </MenuItem>
            </>
          )}
          {canManage && !locked && (
            <MenuItem
              icon={<Copy size={15} />}
            onSelect={() => {
              post<{ id: string }>(`/pages/${pageId}/copy`, {})
                .then((r) => {
                  toast('Page duplicated');
                  navigate(`/w/${wsId}/p/${r.id}`);
                })
                .catch(errorToast);
            }}
          >
              Duplicate
            </MenuItem>
          )}
          {canManage && !locked && (
            <MenuItem icon={<LayoutTemplate size={15} />} onSelect={() => source && void saveTemplate()}>
              Save as template…
            </MenuItem>
          )}
          <MenuItem icon={<History size={15} />} onSelect={onHistory}>
            Version history
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<FileDown size={15} />} onSelect={() => source && void exportMarkdown(source, pageId).catch(errorToast)}>
            Export as Markdown
          </MenuItem>
          <MenuItem icon={<FileDown size={15} />} onSelect={() => void exportPdf(canvas, pageId).catch(errorToast)}>
            Export as PDF…
          </MenuItem>
          <MenuItem icon={<Printer size={15} />} hint={keyLabel(MOD, 'P')} onSelect={() => printPage()}>
            Print
          </MenuItem>
          {printable && (
            <MenuItem icon={<Printer size={15} />} onSelect={() => printSelectionOnly()}>
              Print selection
            </MenuItem>
          )}
          <PrintColourItem />
          {canEdit && (
            <MenuItem icon={<FileUp size={15} />} onSelect={() => source && void importMarkdown(source, pageId)}>
              Import Markdown…
            </MenuItem>
          )}
          {canEdit && (
            <MenuItem icon={<FileUp size={15} />} onSelect={() => void importPdfAsPage(current?.sectionId, (id) => navigate(`/w/${wsId}/p/${id}`))}>
              Import PDF…
            </MenuItem>
          )}
          {canManage && (
            <>
            <MenuSeparator />
            <div className="seg page-menu-seg" role="tablist">
              <button type="button" role="tab" aria-selected={mode === 'move'} className={mode === 'move' ? 'is-active' : ''} onClick={() => setMode('move')}>
                <FolderInput size={13} /> Move to
              </button>
              <button type="button" role="tab" aria-selected={mode === 'copy'} className={mode === 'copy' ? 'is-active' : ''} onClick={() => setMode('copy')}>
                <Copy size={13} /> Copy to
              </button>
            </div>
            {tree.notebooks.map((n) => (
              <div key={n.id}>
                <div className="menu-group-title">{n.name}</div>
                {sectionsOf(n.id).map((s) => (
                  <MenuItem
                    key={s.id}
                    icon={<span className="dot" style={{ background: s.color }} />}
                    checked={mode === 'move' && current?.sectionId === s.id}
                    onSelect={() => run(s.id, sectionPathLabel(tree, s.id, n.name))}
                  >
                    {sectionPathLabel(tree, s.id)}
                  </MenuItem>
                ))}
              </div>
            ))}
            <MenuSeparator />
            <MenuItem
              icon={<Trash2 size={15} />}
              danger
              onSelect={() => void moveToTrash('page', pageId, current?.title ?? '', () => navigate(`/w/${wsId}/notes`))}
            >
              Delete page
            </MenuItem>
            </>
          )}
          </>
          )}
        </div>
  );
}

interface Backlink {
  id: string;
  title: string;
  icon: string | null;
  sectionName: string;
  notebookName: string;
}

/** "Linked from": pages that link here with [[…]]. Refreshes when the tree changes (any page saved). */
function Backlinks({ pageId, wsId }: { pageId: string; wsId: string }) {
  const [links, setLinks] = useState<Backlink[] | null>(null);
  const version = useStore((s) => s.tree.pages.reduce((m, p) => (p.updatedAt > m ? p.updatedAt : m), ''));
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      get<Backlink[]>(`/pages/${pageId}/backlinks`)
        .then((r) => !cancelled && setLinks(r))
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [pageId, version]);
  if (!links?.length) return null;
  return (
    <section className="backlinks" aria-label="Linked from">
      <h4 className="backlinks-title">
        Linked from {links.length} {links.length === 1 ? 'page' : 'pages'}
      </h4>
      {links.map((l) => (
        <Link key={l.id} to={`/w/${wsId}/p/${l.id}`} className="backlink">
          <span className="backlink-icon">{l.icon || <FileText size={15} />}</span>
          <span className="truncate">{l.title || 'Untitled'}</span>
          <span className="muted small truncate">
            {l.notebookName} › {l.sectionName}
          </span>
        </Link>
      ))}
    </section>
  );
}

/** Open-item count on a toolbar button; reads as "(3 open)" to screen readers. */
function PanelBadge({ n }: { n: number }) {
  return (
    <>
      <span className="sr-only"> ({n} open)</span>
      <span className="panel-badge" aria-hidden>
        {n > 99 ? '99+' : n}
      </span>
    </>
  );
}

interface SidePanelProps {
  pageId: string;
  tab: 'tasks' | 'comments';
  onTab: (t: 'tasks' | 'comments') => void;
  canComment: boolean;
  onClose: () => void;
  mobile: boolean;
}

/** Tasks and Comments for the page: a side panel on desktop, a dismissible bottom sheet on phones (#99). */
function PageSidePanel({ pageId, tab, onTab, canComment, onClose, mobile }: SidePanelProps) {
  const sheet = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  useEffect(() => {
    if (!mobile) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobile, onClose]);

  // Swipe down on the sheet's header to close it.
  const onTouchStart = (e: ReactTouchEvent) => {
    if (mobile) drag.current = { y: e.touches[0].clientY, dy: 0 };
  };
  const onTouchMove = (e: ReactTouchEvent) => {
    if (!drag.current || !sheet.current) return;
    drag.current.dy = Math.max(0, e.touches[0].clientY - drag.current.y);
    sheet.current.style.transition = 'none';
    sheet.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const onTouchEnd = () => {
    const d = drag.current;
    drag.current = null;
    if (!d || !sheet.current) return;
    sheet.current.style.transition = '';
    sheet.current.style.transform = '';
    if (d.dy > 60) onClose();
  };

  return (
    <>
      {mobile && <div className="page-sheet-backdrop" onClick={onClose} aria-hidden />}
      <aside ref={sheet} className={`page-panel ${mobile ? 'is-sheet' : ''}`} aria-label={tab === 'tasks' ? 'Tasks on this page' : 'Comments'}>
        <div className="panel-grab" onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
          {mobile && <span className="sheet-handle" aria-hidden />}
          <div className="panel-head">
            <div className="segmented panel-tabs" role="tablist">
              <button role="tab" aria-selected={tab === 'tasks'} className={tab === 'tasks' ? 'is-active' : ''} onClick={() => onTab('tasks')}>
                <CircleCheck size={14} /> Tasks
              </button>
              <button role="tab" aria-selected={tab === 'comments'} className={tab === 'comments' ? 'is-active' : ''} onClick={() => onTab('comments')}>
                <MessageSquare size={14} /> Comments
              </button>
            </div>
            <button className="btn-ghost icon-btn" style={{ marginLeft: 'auto' }} onClick={onClose} title="Close panel" aria-label="Close panel">
              ×
            </button>
          </div>
        </div>
        {tab === 'tasks' ? <PageTasks pageId={pageId} /> : <CommentsPanel pageId={pageId} canComment={canComment} />}
      </aside>
    </>
  );
}

function PageTasks({ pageId }: { pageId: string }) {
  const all = useStore((s) => s.tasks);
  const shared = useShared((s) => s.tasks); // a page shared from another workspace (#98)
  const tasks = sortTasks([...Object.values(all), ...Object.values(shared).filter((t) => !all[t.id])].filter((t) => t.pageId === pageId));
  const open = tasks.filter((t) => t.status === 'open');
  const done = tasks.filter((t) => t.status === 'done');
  const [showDone, setShowDone] = useState(false);
  return (
    <>
      {tasks.length > 0 && (
        <div className="panel-progress">
          <span className="muted small">
            {done.length}/{tasks.length} done
          </span>
          <div className="progress">
            <div style={{ width: `${(done.length / tasks.length) * 100}%` }} />
          </div>
        </div>
      )}
      <div
        className="panel-body"
        onKeyDown={(e) => {
          // Ctrl/Cmd+C or +X on a task here: paste it into a note to copy or move it (task-model §3).
          const k = e.key.toLowerCase();
          if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || (k !== 'c' && k !== 'x')) return;
          if ((e.target as HTMLElement).closest('input, textarea') || !window.getSelection()?.isCollapsed) return;
          const id = (e.target as HTMLElement).closest<HTMLElement>('.task-row[data-task-id]')?.dataset.taskId;
          if (!id) return;
          e.preventDefault();
          if (k === 'x') cutTasks([id]);
          else copyTasks([id]);
        }}
      >
        {open.map((t) => (
          <TaskRow key={t.id} task={t} showSource={false} />
        ))}
        {!tasks.length && (
          <p className="muted small panel-empty">
            No tasks yet. Type <code>/task</code> in the page, or select text and press <code>{keyLabel(MOD, ENTER)}</code> to turn it into a task.
          </p>
        )}
        {done.length > 0 && (
          <button className="btn-ghost btn-sm" onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'Hide' : 'Show'} {done.length} completed
          </button>
        )}
        {showDone && done.map((t) => <TaskRow key={t.id} task={t} showSource={false} />)}
      </div>
    </>
  );
}

/** "Print page colour" (off by default; a per-device choice): rule lines never print. */
function PrintColourItem() {
  const [on, setOn] = useState(printPageColour);
  return (
    <MenuItem
      checked={on}
      keepOpen
      onSelect={() => {
        setPrintPageColour(!on);
        setOn(!on);
      }}
    >
      Print page colour
    </MenuItem>
  );
}
