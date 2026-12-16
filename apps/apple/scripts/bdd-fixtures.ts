// The Apple BDD fixtures (docs/testing/bdd.md, section 6): features/fixtures/ → apps/apple/BDDFixtures/, which project.yml copies
// into the app and the BDD test bundles when the folder exists (only the BDD CI job makes it; it is gitignored, so Release,
// TestFlight and App Store builds never have it). Besides copying sample-data.json, sample.png and the PDF, it writes
// pages.json: page id → its page document (a Yjs update, base64), built like the page-format corpus (scripts/corpus/cases.ts:
// the editor's schema and y-prosemirror's conversion), so the app opens the sample pages like any stored page.
//
//   node --import tsx apps/apple/scripts/bdd-fixtures.ts <features/fixtures> <apps/apple/BDDFixtures>
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { prosemirrorJSONToYXmlFragment } from '@tiptap/y-tiptap';
import { BOXES_KEY, boxField, newBoxMap } from '../../../shared/pageDoc.ts';
import { schema } from '../../../scripts/corpus/schema.ts';

type J = Record<string, unknown>;
type Block = { type: string; text?: string; task?: string; file?: string; width?: number; count?: number; block?: Block };

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: node --import tsx apps/apple/scripts/bdd-fixtures.ts <features/fixtures> <out dir>');
  process.exit(2);
}
const data = JSON.parse(fs.readFileSync(path.join(src, 'sample-data.json'), 'utf8'));

const para = (text: string): J => (text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' });

function blocks(list: Block[]): J[] {
  const outList: J[] = [];
  for (const b of list) {
    switch (b.type) {
      case 'paragraph':
        outList.push(para(b.text ?? ''));
        break;
      case 'task':
        outList.push({ type: 'taskRef', attrs: { taskId: b.task } });
        break;
      case 'image':
        // Corpus mode draws "look-sample" pictures without the network (MediaCache); BDD mode does the same.
        // The block's width too (sample-data's 160): the steps find the picture by it (Steps.swift `Driver.pictureRight`).
        outList.push({ type: 'image', attrs: { src: '/uploads/look-sample.png', alt: b.file ?? '', title: null, ...(b.width ? { width: b.width } : {}) } });
        break;
      case 'repeat':
        for (let n = 1; n <= (b.count ?? 0); n++) {
          const t = b.block!;
          outList.push(...blocks([{ ...t, text: (t.text ?? '').replaceAll('{n}', String(n)) }]));
        }
        break;
      default:
        throw new Error(`unknown block type ${b.type}`);
    }
  }
  return outList;
}

const pages: Record<string, string> = {};
for (const nb of data.notebooks) {
  for (const section of nb.sections) {
    for (const page of section.pages) {
      const doc = new Y.Doc();
      doc.clientID = 1;
      page.boxes.forEach((bx: { id: string; x: number; y: number; width: number; blocks: Block[] }, i: number) => {
        doc.transact(() => {
          doc.getMap(BOXES_KEY).set(bx.id, newBoxMap({ x: bx.x, y: bx.y, w: bx.width, z: i + 1, wide: false }));
          prosemirrorJSONToYXmlFragment(schema, { type: 'doc', content: blocks(bx.blocks) }, doc.getXmlFragment(boxField(bx.id)));
        });
      });
      pages[page.id] = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    }
  }
}

fs.mkdirSync(out, { recursive: true });
for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(out, f));
fs.writeFileSync(path.join(out, 'pages.json'), JSON.stringify(pages, null, 1) + '\n');
console.log(`BDD fixtures: ${Object.keys(pages).length} pages -> ${out}`);
