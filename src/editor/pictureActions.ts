// What a box editor can ask the canvas to do with a selected picture (docs/design/images.md, phase B): the image bar's
// "Float on page" / "Put back in text", and Delete on a picture in a picture box (the box goes with it). The canvas
// (CanvasEditor) registers its actions per page doc; an editor finds them through its doc, as pageUndoOf does.
import { Extension, type Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import type * as Y from 'yjs';

export interface PictureActions {
  /** Is box `boxId` a picture box (pictureBox.ts)? */
  isPictureBox: (boxId: string) => boolean;
  /** The picture at top-level block `index` of `boxId` becomes a picture box where it is now. */
  float: (boxId: string, index: number) => void;
  /** The picture of picture box `boxId` goes back into the text of the box under it. */
  putBack: (boxId: string, index: number) => void;
  /** Remove picture box `boxId` (its picture was deleted): one undo step. */
  remove: (boxId: string) => void;
}

const byDoc = new WeakMap<Y.Doc, PictureActions>();

/** The canvas of `doc` handles its pictures; returns the removal. */
export function registerPictureActions(doc: Y.Doc, actions: PictureActions): () => void {
  byDoc.set(doc, actions);
  return () => {
    if (byDoc.get(doc) === actions) byDoc.delete(doc);
  };
}

/** The selected picture of a box editor on a canvas, when it is a top-level block: its box, its index and the canvas's actions. */
export interface SelectedPicture {
  actions: PictureActions;
  boxId: string;
  index: number;
  inPictureBox: boolean;
}

export function selectedPicture(editor: Editor | null | undefined): SelectedPicture | null {
  if (!editor || editor.isDestroyed) return null;
  const sel = editor.state.selection;
  if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image' || sel.$from.depth !== 0) return null;
  const doc = (ySyncPluginKey.getState(editor.state) as { doc?: Y.Doc } | undefined)?.doc;
  const actions = doc ? byDoc.get(doc) : undefined;
  const boxId = editor.view.dom.closest<HTMLElement>('.canvas-box')?.dataset.boxId;
  if (!actions || !boxId) return null;
  return { actions, boxId, index: sel.$from.index(), inPictureBox: actions.isPictureBox(boxId) };
}

/** Delete / Backspace on the picture of a picture box: the box goes with it (one undo step). Elsewhere: as usual. */
export const PictureKeys = Extension.create({
  name: 'pictureKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    const remove = () => {
      if (!this.editor.isEditable) return false;
      const p = selectedPicture(this.editor);
      if (!p?.inPictureBox) return false;
      p.actions.remove(p.boxId);
      return true;
    };
    return { Delete: remove, Backspace: remove };
  },
});
