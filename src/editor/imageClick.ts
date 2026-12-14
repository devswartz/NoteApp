// A click beside a picture puts the caret after it (like OneNote and the native apps), instead
// of selecting the picture. A block image's node view (the resizable container) spans the
// line's full width, so ProseMirror counted a click to the right of the picture as a click on
// the image node and made a node selection; the next typed letter then replaced the picture.
// Clicks on the picture itself (and on its resize handles) still select it.
import { Extension } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { Plugin, PluginKey, TextSelection, type Selection } from '@tiptap/pm/state';

/**
 * Where the caret goes after the image at `imagePos`: into the line after it when that line is
 * empty, otherwise a gap cursor just after the picture. Typing at the gap cursor starts a new
 * line after the picture (ProseMirror wraps the text in a paragraph) and Enter does the same
 * (createParagraphNear), so the picture and any text below it are kept.
 */
export function selectionAfterImage(doc: Node, imagePos: number): Selection {
  const image = doc.nodeAt(imagePos);
  const after = imagePos + (image?.nodeSize ?? 1);
  const $after = doc.resolve(after);
  const next = $after.nodeAfter;
  if (next?.isTextblock && next.content.size === 0) return TextSelection.create(doc, after + 1);
  return new GapCursor($after);
}

/** The picture inside an image node's DOM (the node view wraps it in a resize container). */
function pictureOf(dom: globalThis.Node | null): HTMLElement | null {
  if (!(dom instanceof HTMLElement)) return null;
  return dom.tagName === 'IMG' ? dom : dom.querySelector('img');
}

export const ImageClickCaret = Extension.create({
  name: 'imageClickCaret',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('imageClickCaret'),
        props: {
          handleClickOn(view, _pos, node, nodePos, event, direct) {
            if (!direct || node.type.name !== 'image' || !view.editable) return false;
            if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
            if ((event.target as Element | null)?.closest?.('[data-resize-handle]')) return false;
            const picture = pictureOf(view.nodeDOM(nodePos));
            if (!picture || event.clientX <= picture.getBoundingClientRect().right) return false; // on the picture: select it
            if (!view.hasFocus()) view.focus(); // as ProseMirror does when a click selects
            view.dispatch(view.state.tr.setSelection(selectionAfterImage(view.state.doc, nodePos)).scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});
