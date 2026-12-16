// RTL spike (docs/design/rtl-spike.md): every text block and list item is drawn in the direction of
// its first strong character (Arabic/Hebrew → right to left, Latin → left to right), the way OneNote,
// Word and Google Docs do it. A block with no strong character (empty, digits only) gets no dir and
// follows its container, then the box, then the interface: an empty line starts on the right in an
// Arabic interface.
//
// This is a decoration, not a schema attribute: nothing is written to the page's Y.Doc, so older web
// clients and the native core (which only knows the schema in tests/editor/schema.json) see no change.
// TipTap 3's own `textDirection: 'auto'` option was not used because it adds a `dir` attribute with a
// default to every node type, which y-prosemirror then syncs into every element.
// A stored per-paragraph override (force RTL/LTR) would need that attribute; see the spike doc.
//
// Why not plain dir="auto" (the first try): (1) dir="auto" skips descendants that carry their own dir,
// so a list item whose paragraph had dir="auto" found no strong character and stayed left to right
// (marker on the left of a right-aligned Arabic item); (2) TipTap's checklist item holds a visually
// hidden "Task item checkbox for …" label in English before the text, so dir="auto" on the item always
// said left to right. Computing it here from the node's own text avoids both, and is the same rule the
// native apps would compute in the Rust core (unicode-bidi's base direction, rule P2/P3).
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';

/** Containers whose own direction places something (list marker, checkbox, quote bar, callout icon). */
const CONTAINERS = new Set(['listItem', 'taskItem', 'blockquote', 'callout', 'tableCell', 'tableHeader', 'detailsSummary', 'details']);

// Strong right-to-left: Hebrew, Arabic, Syriac, Thaana, NKo, Samaritan, Mandaic, Arabic presentation forms, RLM/ALM.
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿‏؜]|\uD802[\uDC00-\uDFFF]|\uD83A[\uDC00-\uDFFF]/;
const LETTER = /[\p{L}‎]/u;

/** 'rtl' / 'ltr' from the first strong character, or null when there is none. */
export function firstStrong(text: string): 'rtl' | 'ltr' | null {
  for (const ch of text) {
    if (RTL.test(ch)) return 'rtl';
    if (LETTER.test(ch)) return 'ltr';
  }
  return null;
}

/** The text a container's direction comes from: its first text block (a list item's own line, not its sub-list). */
function leadText(node: PMNode): string {
  let text = '';
  node.descendants((n) => {
    if (text || !n.isTextblock) return !text;
    text = n.textContent || ' ';
    return false;
  });
  return text;
}

function decorate(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    const dir = node.isTextblock ? firstStrong(node.textContent) : CONTAINERS.has(node.type.name) ? firstStrong(leadText(node)) : null;
    if (dir) decos.push(Decoration.node(pos, pos + node.nodeSize, { dir }));
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, decos);
}

const key = new PluginKey<DecorationSet>('bidiAuto');

export const BidiAuto = Extension.create({
  name: 'bidiAuto',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => decorate(state.doc),
          // Spike: a full pass on every change. Fine for box-sized docs; a real version maps the
          // set and only redoes the changed blocks.
          apply: (tr, old) => (tr.docChanged ? decorate(tr.doc) : old),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});
