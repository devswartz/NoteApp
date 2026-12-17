// [[Page links]]: an inline node pointing at another page by id. It renders the
// page's current title and icon from the tree, so renames show up everywhere.
// Type "[[" to pick a page (or create one); backlinks are listed under the page.
import { Node, mergeAttributes, type Editor, type Range } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import Suggestion from '@tiptap/suggestion';
import { PluginKey } from '@tiptap/pm/state';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { create } from 'zustand';
import { FileText, Plus } from 'lucide-react';
import { PageKindIcon } from '../components/PageKindIcon.tsx';
import { post } from '../api.ts';
import { errorToast, useStore } from '../store.ts';
import { pageItems, type PageItem } from './pageItems.ts';
import { unifiedPage, useUnified, workspaceOfPage } from '../store/unified.ts';

export type { PageItem };

export interface PageLinkOptions {
  /** The page being edited: excluded from suggestions, and where "Create" puts the new page. */
  pageId: string;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    pageLink: {
      insertPageLink: (pageId: string) => ReturnType;
    };
  }
}

const pageLinkKey = new PluginKey('pageLinkSuggestion');

export const PageLink = Node.create<PageLinkOptions>({
  name: 'pageLink',
  priority: 1000, // ahead of the list-indent keymaps: Tab picks from the open [[ menu instead of indenting
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { pageId: '' };
  },
  addAttributes() {
    return {
      pageId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-page-id'),
        renderHTML: (a) => ({ 'data-page-id': a.pageId }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'a[data-type="page-link"]' }];
  },
  renderHTML({ HTMLAttributes, node }) {
    const page = linkedPage(node.attrs.pageId);
    return ['a', mergeAttributes(HTMLAttributes, { 'data-type': 'page-link', class: 'page-link' }), page?.title || 'Untitled'];
  },
  renderMarkdown(node) {
    const page = linkedPage(node.attrs?.pageId);
    return `[[${page?.title || 'Untitled'}]]`;
  },
  renderText({ node }) {
    const page = linkedPage(node.attrs.pageId);
    return `[[${page?.title || 'Untitled'}]]`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(PageLinkView, { as: 'span' });
  },
  addCommands() {
    return {
      insertPageLink:
        (pageId) =>
        ({ commands }) =>
          commands.insertContent([{ type: this.name, attrs: { pageId } }, { type: 'text', text: ' ' }]),
    };
  },
  addProseMirrorPlugins() {
    const self = this;
    return [
      Suggestion<PageItem>({
        editor: this.editor,
        pluginKey: pageLinkKey,
        char: '[[',
        allowSpaces: true,
        allowedPrefixes: null,
        allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
        items: ({ query }) => pageItems(query, self.options.pageId, useStore.getState().tree),
        command: ({ editor, range, props }) => void pickPage(editor, range, props, self.options.pageId),
        render: () => ({
          onStart: (p) => useMenu.setState({ open: true, items: p.items, index: 0, rect: p.clientRect?.() ?? null, pick: (i) => p.command(i) }),
          onUpdate: (p) => useMenu.setState({ items: p.items, index: 0, rect: p.clientRect?.() ?? null, pick: (i) => p.command(i) }),
          onExit: () => useMenu.setState({ open: false, items: [], pick: null }),
          onKeyDown: ({ event }) => {
            const s = useMenu.getState();
            if (!s.open) return false;
            const n = Math.max(1, s.items.length);
            if (event.key === 'ArrowDown') return useMenu.setState({ index: (s.index + 1) % n }), true;
            if (event.key === 'ArrowUp') return useMenu.setState({ index: (s.index - 1 + n) % n }), true;
            if (event.key === 'Tab' && event.shiftKey) return true; // Shift+Tab: nothing while the menu is open
            if (event.key === 'Enter' || event.key === 'Tab') {
              const item = s.items[s.index];
              if (item && s.pick) s.pick(item);
              return !!item || event.key === 'Tab';
            }
            if (event.key === 'Escape') return useMenu.setState({ open: false }), true;
            return false;
          },
        }),
      }),
    ];
  },
});

// ───────────── Suggestions ─────────────

async function pickPage(editor: Editor, range: Range, item: PageItem, currentPageId: string) {
  if (item.kind === 'page') {
    editor.chain().focus().deleteRange(range).insertPageLink(item.page.id).run();
    return;
  }
  editor.chain().focus().deleteRange(range).run();
  const at = editor.state.selection.from;
  const id = await createLinkedPage(item.title, currentPageId);
  if (id && !editor.isDestroyed) editor.chain().focus().setTextSelection(Math.min(at, editor.state.doc.content.size)).insertPageLink(id).run();
}

/** The page an editor's [[links]] belong to (where "Create" puts new pages, and excluded from suggestions). */
export function pageIdOfEditor(editor: Editor): string {
  return (editor.extensionManager.extensions.find((e) => e.name === 'pageLink')?.options as PageLinkOptions | undefined)?.pageId ?? '';
}

/** Create a page titled `title` next to `currentPageId` (same section) for a link to it. Its id, or null (failed: says so). */
export async function createLinkedPage(title: string, currentPageId: string): Promise<string | null> {
  const sectionId = useStore.getState().tree.pages.find((p) => p.id === currentPageId)?.sectionId;
  if (!sectionId) return null;
  try {
    const { id } = await post<{ id: string }>(`/sections/${sectionId}/pages`, { title, kind: 'canvas' });
    const now = new Date().toISOString();
    // Show it right away; the tree event refreshes the real row.
    useStore.setState((s) =>
      s.tree.pages.some((p) => p.id === id)
        ? s
        : { tree: { ...s.tree, pages: [...s.tree.pages, { id, sectionId, title, icon: null, kind: 'canvas', position: Infinity, updatedAt: now, updatedBy: null }] } },
    );
    return id;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

interface MenuState {
  open: boolean;
  items: PageItem[];
  index: number;
  rect: DOMRect | null;
  pick: ((item: PageItem) => void) | null;
}
const useMenu = create<MenuState>(() => ({ open: false, items: [], index: 0, rect: null, pick: null }));

export function PageLinkMenuView() {
  const { open, items, index, rect, pick } = useMenu();
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  if (!open || !rect) return null;
  const top = rect.bottom + 6 + 300 > window.innerHeight ? Math.max(8, rect.top - 306) : rect.bottom + 6;
  const left = Math.min(rect.left, window.innerWidth - 320);
  return createPortal(
    <div className="popover slash-menu page-link-menu" style={{ top, left }} ref={listRef} onMouseDown={(e) => e.preventDefault()}>
      <div className="menu-label-row">Link to page</div>
      {!items.length && <div className="muted small page-link-empty">Type a page title…</div>}
      {items.map((item, i) => (
        <button
          key={item.kind === 'page' ? item.page.id : 'create'}
          className={`slash-item page-link-item ${i === index ? 'is-active' : ''}`}
          onMouseEnter={() => useMenu.setState({ index: i })}
          onClick={() => pick?.(item)}
        >
          <span className="page-link-item-icon">
            {item.kind === 'create' ? <Plus size={15} /> : item.page.icon ? item.page.icon : <PageKindIcon kind={item.page.kind} size={15} />}
          </span>
          <span className="page-link-item-text">
            <span className="slash-title truncate">{item.kind === 'create' ? `Create “${item.title}”` : item.page.title || 'Untitled'}</span>
            {item.kind === 'page' && <span className="slash-desc truncate">{item.crumb}</span>}
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

// ───────────── Node view ─────────────

function PageLinkView({ node, selected }: ReactNodeViewProps) {
  const id = node.attrs.pageId as string;
  // A page in this workspace, else one in another of the user's workspaces (/tree): a link keeps working when its
  // notebook was moved to another workspace (POST /notebooks/:id/move-workspace), and opens it there.
  const local = useStore((s) => s.tree.pages.find((p) => p.id === id));
  const unifiedTree = useUnified((s) => s.tree);
  const elsewhere = local ? undefined : unifiedTree ? unifiedPage(id) : undefined;
  const page = local ?? elsewhere;
  const currentWs = useStore((s) => s.wsId);
  const wsId = (elsewhere && workspaceOfPage(id)) || currentWs;
  const loaded = useStore((s) => s.treeLoaded);
  return (
    <NodeViewWrapper as="span" className={`page-link ${selected ? 'is-selected' : ''} ${page ? '' : 'is-missing'}`} data-page-id={id}>
      {page ? (
        <Link to={`/w/${wsId}/p/${id}`} contentEditable={false} draggable={false}>
          <span className="page-link-icon">{page.icon || <FileText size={14} />}</span>
          <span className="page-link-title">{page.title || 'Untitled'}</span>
        </Link>
      ) : (
        // Opens the page's "not found" screen, which offers Request access when it is in a notebook not shared with you.
        <Link to={`/w/${wsId}/p/${id}`} contentEditable={false} draggable={false} title="This page was deleted or you don't have access (open it to request access)">
          <span className="page-link-icon">
            <FileText size={14} />
          </span>
          <span className="page-link-title">{loaded ? 'Page unavailable' : '…'}</span>
        </Link>
      )}
    </NodeViewWrapper>
  );
}

/** The linked page's row: this workspace's tree first, then every workspace's (/tree). */
function linkedPage(id: string | null | undefined) {
  if (!id) return undefined;
  return useStore.getState().tree.pages.find((p) => p.id === id) ?? unifiedPage(id);
}
