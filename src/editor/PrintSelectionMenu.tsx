// Right-click on a link in a note: Open link and Edit link (./linkClicks.ts: a click opens it).
// Right-click on a selection: a small menu with "Make link" (text in an editable box), "Print selection" and Copy. It only takes the right-click over
// something selected: picked text, picked boxes, or a text selection of more than one word. Everywhere else the
// browser's own menu stays, so spelling suggestions still work: a web page can't add to the browser's menu, so
// right-clicking a single selected word (the usual way to correct it) is left alone too.
import { useEffect, useRef } from 'react';
import { Copy, ExternalLink, Link2, Pencil, Printer } from 'lucide-react';
import { TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import { MOD, MenuItem, keyLabel, useContextMenu } from '../components/ui.tsx';
import { openLinkEditor } from './LinkEditor.tsx';
import { linkAt, openLinkHref } from './linkClicks.ts';
import { toast } from '../store.ts';
import { t } from '../i18n/index.ts';
import { printSelectionOnly } from './exportPage.ts';
import { selectionEditor, useBoxSelection } from './boxSelection.ts';
import { linePicks } from './linePicks.ts';
import { selectionBlocks } from '../print/selectionContent.ts';
import { blocksText } from './boxClipboard.ts';
import { taskLine, writeBlocks, writeClip } from './clipboardOut.ts';
import { inlineCopySlice } from './copySlice.ts';
import { pageSchema } from './canvasDoc.ts';
import type { JSONContent } from '@tiptap/core';

/** What "Copy" takes, as blocks (so lists and formatting survive): picked lines, else picked boxes, else the selection. */
function selectionContent(pageId: string): JSONContent[] {
  const lines = linePicks.orderedBlocks(pageId);
  if (lines.length) return lines;
  const picked = useBoxSelection.getState();
  if (picked.pageId === pageId && picked.ids.length) return linePicks.boxBlocks(pageId, picked.ids);
  const ed = selectionEditor(pageId);
  return ed && !ed.isDestroyed ? selectionBlocks(ed.state.selection) : [];
}

/**
 * Part of one line selected (no picked lines or boxes): what Ctrl+C would put on the clipboard, the words as an open
 * slice, so they paste inside a line instead of as a paragraph or bullet of their own (copySlice.ts). Null otherwise.
 */
function inlineCopy(pageId: string): { html: string; text: string } | null {
  if (linePicks.orderedBlocks(pageId).length) return null;
  const picked = useBoxSelection.getState();
  if (picked.pageId === pageId && picked.ids.length) return null;
  const ed = selectionEditor(pageId);
  const slice = ed && !ed.isDestroyed ? inlineCopySlice(ed.state.selection) : null;
  if (!ed || !slice) return null;
  const { dom, text } = ed.view.serializeForClipboard(slice);
  return { html: dom.innerHTML, text };
}

/** Copy the selection to the clipboard as HTML and text; says so. */
function copySelection(pageId: string) {
  const said = [() => toast('Copied'), () => toast('Couldn’t copy')] as const;
  const inline = inlineCopy(pageId);
  if (inline) return void writeClip(inline.html, inline.text).then(...said);
  const blocks = selectionContent(pageId);
  if (!blocks.length) return;
  void writeBlocks(blocks, pageSchema(pageId), blocksText(blocks, taskLine)).then(...said);
}

/** Did this right-click land on something that "Print selection" would print? */
function onSelection(e: MouseEvent, pageId: string): boolean {
  const t = e.target as HTMLElement | null;
  if (!t?.closest) return false;
  const hit = linePicks.hit(pageId, t, e.clientX, e.clientY);
  // Picked text or a picked box; or, once something is picked, the live selection too (it prints with the picks).
  if (hit === 'pick' || t.closest('.canvas-box.is-picked') || (hit === 'selection' && linePicks.count(pageId) > 0)) return true;
  const ed = selectionEditor(pageId);
  if (!ed || ed.isDestroyed || ed.state.selection.empty || !ed.view.dom.contains(t)) return false;
  const { from, to } = ed.state.selection;
  const at = ed.view.posAtCoords({ left: e.clientX, top: e.clientY });
  if (!at || at.pos < from || at.pos > to) return false;
  // A single word keeps the browser's menu (spelling suggestions); more than one word or line gets ours. (Trimmed: a
  // double-click can take in the paragraph break after a word, which doesn't make it a multi-line selection.)
  return /\s/.test(ed.state.doc.textBetween(from, to, '\n', ' ').trim());
}

/** A text selection in an editable box (not picked lines or boxes): "Make link" can link it to a web address or a page. */
function linkable(pageId: string): boolean {
  if (linePicks.count(pageId)) return false;
  const ed = selectionEditor(pageId);
  return !!ed && !ed.isDestroyed && ed.isEditable && !ed.state.selection.empty;
}

/** The link that was right-clicked: its editor, address and text range. */
type ClickedLink = { editor: Editor; href: string; from: number; to: number };

function clickedLink(e: MouseEvent): ClickedLink | null {
  const a = linkAt(e.target);
  const editor = (a?.closest('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null)?.editor;
  if (!a || !editor || editor.isDestroyed) return null;
  try {
    const from = editor.view.posAtDOM(a, 0);
    return { editor, href: a.getAttribute('href') ?? '', from, to: from + (a.textContent ?? '').length };
  } catch {
    return null;
  }
}

/** Edit link: the link's text selected, then the link editor (the same as Ctrl/Cmd+K inside it). */
function editLink({ editor, from, to }: ClickedLink) {
  if (editor.isDestroyed || !editor.isEditable) return;
  const max = editor.state.doc.content.size;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, Math.min(from, max), Math.min(to, max))));
  openLinkEditor(editor);
}

export function PrintSelectionMenu({ pageId }: { pageId: string }) {
  // What the right-click was on: a link (Open/Edit link), and whether it was also on the selection (Print, Copy).
  const link = useRef<ClickedLink | null>(null);
  const onSel = useRef(true);
  const menu = useContextMenu(() => (
    <div className="menu" role="menu" aria-label={link.current ? t('editor.link.menu') : t('editor.selection.menu')}>
      {link.current && (
        <MenuItem icon={<ExternalLink size={15} />} onSelect={() => link.current && openLinkHref(link.current.href)}>
          {t('editor.link.open')}
        </MenuItem>
      )}
      {link.current?.editor.isEditable && (
        <MenuItem icon={<Pencil size={15} />} hint={keyLabel(MOD, 'K')} onSelect={() => link.current && editLink(link.current)}>
          {t('editor.link.edit')}
        </MenuItem>
      )}
      {!link.current && linkable(pageId) && (
        <MenuItem icon={<Link2 size={15} />} hint={keyLabel(MOD, 'K')} onSelect={() => openLinkEditor(selectionEditor(pageId)!, { insert: true })}>
          Make link
        </MenuItem>
      )}
      {onSel.current && (
        <>
          <MenuItem icon={<Printer size={15} />} onSelect={() => printSelectionOnly()}>
            Print selection
          </MenuItem>
          <MenuItem
            icon={<Copy size={15} />}
            onSelect={() => copySelection(pageId)}
          >
            Copy
          </MenuItem>
        </>
      )}
    </div>
  ));
  const open = useRef(menu.openAt);
  open.current = menu.openAt;
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      // Another menu (a box's own options) already took it.
      if (e.defaultPrevented) return;
      const sel = onSelection(e, pageId);
      const lk = clickedLink(e);
      if (!sel && !lk) return;
      link.current = lk;
      onSel.current = sel;
      e.preventDefault();
      open.current(e.clientX, e.clientY);
    };
    // Ctrl/Cmd+C with text picked copies every picked range (the browser would copy only the live selection).
    const onCopy = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'c' || !linePicks.count(pageId)) return;
      if (!linePicks.orderedBlocks(pageId).length) return;
      e.preventDefault();
      copySelection(pageId);
    };
    document.addEventListener('contextmenu', onContext);
    window.addEventListener('keydown', onCopy, true);
    return () => {
      document.removeEventListener('contextmenu', onContext);
      window.removeEventListener('keydown', onCopy, true);
    };
  }, [pageId]);
  return menu.menu;
}
