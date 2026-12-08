// The one link editor, for web links and page links: Ctrl/Cmd+K (with text selected, inside a link or on a page link), the ribbon's
// and the selection bubble's Link button, the slash menu and the right-click menu's "Make link". Two fields, like OneNote's
// "Text to display" + "Address". The address takes a pasted or typed URL; anything that isn't a URL searches pages (every page
// the user can see, title + path, like [[) with "Create page '…'" at the end. Picking a page makes a page link, the same node
// [[ makes (PageLink.tsx): it takes the place of the selected text, or goes in at the cursor showing the page's title.
// On an existing link or page link the same editor opens, with Open and Remove.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { NodeSelection } from '@tiptap/pm/state';
import { ExternalLink, Link2Off, Plus } from 'lucide-react';
import { platform } from '../platform/index.ts';
import { useStore } from '../store.ts';
import { PageKindIcon } from '../components/PageKindIcon.tsx';
import { closeUndoGroup } from './pageUndo.ts';
import { pageItems, type PageItem } from './pageItems.ts';
import { looksLikeUrl, normaliseUrl } from './linkAddress.ts';

export { looksLikeUrl, normaliseUrl };
import { createLinkedPage, pageIdOfEditor } from './PageLink.tsx';

interface LinkState {
  editor: Editor | null;
  /** The text range being linked, captured when the editor opened (focus moves to the inputs). Empty when inserting. */
  range: { from: number; to: number } | null;
  /** Editing a page link: where its node is and the page it points at. */
  pageLink: { pos: number; pageId: string } | null;
}
const useLink = create<LinkState>(() => ({ editor: null, range: null, pageLink: null }));

/** The page link to edit: the selected one, or the one right beside the caret (a click on a page link opens the page instead). */
function selectedPageLink(editor: Editor): { pos: number; pageId: string } | null {
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection) return sel.node.type.name === 'pageLink' ? { pos: sel.from, pageId: sel.node.attrs.pageId as string } : null;
  if (!sel.empty) return null;
  const { nodeBefore, nodeAfter } = sel.$from;
  if (nodeAfter?.type.name === 'pageLink') return { pos: sel.from, pageId: nodeAfter.attrs.pageId as string };
  if (nodeBefore?.type.name === 'pageLink') return { pos: sel.from - 1, pageId: nodeBefore.attrs.pageId as string };
  return null;
}

/**
 * Open the link editor for the current selection. Returns false if there's nothing to link.
 * With `insert`, an empty selection outside a link opens it to insert a new link at the cursor.
 */
export function openLinkEditor(editor: Editor, opts: { insert?: boolean } = {}): boolean {
  if (!editor.isEditable) return false;
  const pageLink = selectedPageLink(editor);
  if (pageLink) {
    useLink.setState({ editor, range: { from: pageLink.pos, to: pageLink.pos + 1 }, pageLink });
    return true;
  }
  if (editor.state.selection.empty && !editor.isActive('link') && !opts.insert) return false;
  if (editor.isActive('link')) editor.chain().extendMarkRange('link').run();
  const { from, to } = editor.state.selection;
  useLink.setState({ editor, range: { from, to }, pageLink: null });
  return true;
}

/**
 * Give `range` the text `text`, linked to `href` (null: not linked), in one transaction (one undo step).
 * Unchanged text keeps its per-character marks; new text takes the marks at the range start.
 */
export function applyLink(editor: Editor, range: { from: number; to: number }, text: string, href: string | null) {
  const { state } = editor;
  const linkType = state.schema.marks.link;
  if (!linkType || !text) return;
  const { from, to } = range;
  const original = state.doc.textBetween(from, to, ' ');
  const tr = state.tr;
  let end = to;
  if (text === original && from < to) {
    tr.removeMark(from, to, linkType);
    if (href) tr.addMark(from, to, linkType.create({ href }));
  } else {
    const startMarks =
      from < to ? (state.doc.nodeAt(from)?.marks ?? state.doc.resolve(from).marks()) : (state.storedMarks ?? state.doc.resolve(from).marks());
    let marks = linkType.removeFromSet(startMarks);
    if (href) marks = linkType.create({ href }).addToSet(marks);
    if (from < to) tr.replaceWith(from, to, state.schema.text(text, marks));
    else tr.insert(from, state.schema.text(text, marks));
    end = from + text.length;
  }
  if (from < to) {
    // The edited text stays selected, as before.
    tr.setSelection(TextSelection.create(tr.doc, from, end));
  } else {
    // A new link: the cursor goes after it, and what's typed next isn't linked.
    tr.setSelection(TextSelection.create(tr.doc, end));
    tr.removeStoredMark(linkType);
  }
  // Its own undo step: typing just before it (within Yjs's half-second grouping) would otherwise undo with it.
  closeUndoGroup(editor);
  editor.view.dispatch(tr.scrollIntoView());
  closeUndoGroup(editor);
  editor.commands.focus();
}

export function LinkEditorView() {
  const editor = useLink((s) => s.editor);
  if (!editor) return null;
  return <LinkEditorInner editor={editor} />;
}

function LinkEditorInner({ editor }: { editor: Editor }) {
  const range = useLink((s) => s.range);
  const pageLink = useLink((s) => s.pageLink);
  const tree = useStore((s) => s.tree);
  const linkedPage = pageLink ? tree.pages.find((p) => p.id === pageLink.pageId) : undefined;
  const current = pageLink ? '' : ((editor.getAttributes('link').href as string | undefined) ?? '');
  const [initialText] = useState(() => (pageLink ? '' : range && range.from < range.to ? editor.state.doc.textBetween(range.from, range.to, ' ') : ''));
  const [text, setText] = useState(initialText);
  const [value, setValue] = useState(current);
  const [index, setIndex] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const currentPageId = pageIdOfEditor(editor);
  // Words, not a URL: the matching pages (and "Create page"), as [[ shows them.
  const searching = !!value.trim() && !looksLikeUrl(value);
  const items: PageItem[] = searching ? pageItems(value, currentPageId, tree) : [];
  const close = (refocus = true) => {
    useLink.setState({ editor: null, range: null, pageLink: null });
    if (refocus) editor.commands.focus();
  };

  useLayoutEffect(() => {
    const { from, to } = editor.state.selection;
    const a = editor.view.coordsAtPos(from);
    const b = editor.view.coordsAtPos(to);
    const width = box.current?.offsetWidth ?? 360;
    setPos({ top: Math.max(a.bottom, b.bottom) + 8, left: Math.min(Math.max(8, a.left), window.innerWidth - width - 8) });
    // An existing link, a page link or selected text: straight to the address; a new link with nothing selected: its text first.
    const first = current || initialText || pageLink ? input.current : textInput.current;
    first?.focus();
    first?.select();
  }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = () => {
    const href = normaliseUrl(value);
    const r = range ?? editor.state.selection;
    if (pageLink) {
      // A page link's address changed to a URL: it becomes a web link with that text (or the page's title).
      if (!href) return close();
      close(false);
      applyLink(editor, { from: r.from, to: r.to }, text || linkedPage?.title || value.trim(), href);
      return;
    }
    // Empty text: the address is the text (with no address either, the text stays as it was).
    const label = text || (href ? value.trim() : initialText);
    close(false);
    if (label) applyLink(editor, { from: r.from, to: r.to }, label, href);
    else editor.commands.focus();
  };

  /** Link to a page (creating it first for "Create page"): the selection (or the page link being edited) becomes the page link. */
  const pick = async (item: PageItem) => {
    const r = range ?? editor.state.selection;
    close(false);
    const id = item.kind === 'page' ? item.page.id : await createLinkedPage(item.title, currentPageId);
    if (!id || editor.isDestroyed) return;
    const at = { from: Math.min(r.from, editor.state.doc.content.size), to: Math.min(r.to, editor.state.doc.content.size) };
    closeUndoGroup(editor);
    editor.chain().focus().insertContentAt(at, [{ type: 'pageLink', attrs: { pageId: id } }, { type: 'text', text: ' ' }]).run();
    closeUndoGroup(editor);
  };

  const remove = () => {
    if (pageLink) {
      // The page link goes back to plain text: the page's title.
      const title = linkedPage?.title || 'Untitled';
      close(false);
      editor.chain().focus().insertContentAt({ from: pageLink.pos, to: pageLink.pos + 1 }, title).run();
      return;
    }
    const chain = editor.chain().focus();
    if (range) chain.setTextSelection(range);
    chain.unsetLink().run();
    close(false);
  };

  const open = () => {
    if (pageLink) {
      const a = (editor.view.nodeDOM(pageLink.pos) as HTMLElement | null)?.querySelector('a');
      close(false);
      a?.click(); // the page link's own router link
    } else platform.openExternal(current);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const fromAddress = e.currentTarget === input.current;
    if (fromAddress && items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[Math.min(index, items.length - 1)];
      if (item) void pick(item);
      else apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const hasLink = !!current || !!pageLink;
  return createPortal(
    <div ref={box} className="popover link-editor" style={pos ?? { top: -9999, left: -9999 }} role="dialog" aria-label={pageLink ? 'Edit page link' : 'Link'}>
      {pageLink && (
        <div className="link-current muted small">
          Links to <strong>{linkedPage?.title || 'Untitled'}</strong>
        </div>
      )}
      {/* Searching pages: a page link shows the page's title, so there is no text to set. */}
      <div className="link-field" hidden={searching}>
        <span className="link-label" aria-hidden>
          Text
        </span>
        <input
          ref={textInput}
          className="input link-input link-text-input"
          aria-label="Text to display"
          placeholder={pageLink ? 'The page’s title' : 'Text to display'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div className="link-field">
        <span className="link-label" aria-hidden>
          Address
        </span>
        <input
          ref={input}
          className="input link-input"
          aria-label="Address"
          placeholder={pageLink ? 'Paste a link or search pages…' : 'Paste a link or type a page name…'}
          value={value}
          aria-controls="link-page-results"
          aria-autocomplete="list"
          onChange={(e) => {
            setValue(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        {hasLink && (
          <>
            <button type="button" className="btn-ghost icon-btn" title={pageLink ? 'Open page' : 'Open link'} aria-label={pageLink ? 'Open page' : 'Open link'} onClick={open}>
              <ExternalLink size={15} />
            </button>
            <button type="button" className="btn-ghost icon-btn" title="Remove link" aria-label="Remove link" onClick={remove}>
              <Link2Off size={15} />
            </button>
          </>
        )}
      </div>
      {items.length > 0 && (
        <div className="link-pages" id="link-page-results" role="listbox" aria-label="Pages">
          {items.map((item, i) => (
            <button
              key={item.kind === 'page' ? item.page.id : 'create'}
              type="button"
              role="option"
              aria-selected={i === index}
              className={`slash-item page-link-item ${i === index ? 'is-active' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pick(item)}
            >
              <span className="page-link-item-icon">
                {item.kind === 'create' ? <Plus size={15} /> : item.page.icon ? item.page.icon : <PageKindIcon kind={item.page.kind} size={15} />}
              </span>
              <span className="page-link-item-text">
                <span className="slash-title truncate">{item.kind === 'create' ? `Create page “${item.title}”` : item.page.title || 'Untitled'}</span>
                {item.kind === 'page' && <span className="slash-desc truncate">{item.crumb}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}
