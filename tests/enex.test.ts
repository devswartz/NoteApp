// Evernote .enex reading and ENML → editor JSON (server/enex.ts): every mapping, the XXE / entity guard, chunk
// boundaries anywhere, and linear time on large and pathological files.
import './helpers/env.ts'; // before any server module: no default data/noteapp.db
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getSchema, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import ImageExt from '@tiptap/extension-image';
import { colorExtensions } from '../src/editor/colors.ts';
import { convertEnml, decodeXml, ENCRYPTED_PLACEHOLDER, enexDate, enexLimits, readEnex, XmlBad, XmlUnsafe, type EnexNote, type EnexResource } from '../server/enex.ts';

const atom = (name: string, attrs: string[]) => Node.create({ name, group: 'block', atom: true, addAttributes: () => Object.fromEntries(attrs.map((a) => [a, { default: null }])) });
const schema = getSchema([StarterKit.configure({ heading: { levels: [1, 2, 3] } }), TableKit, ImageExt, ...colorExtensions, atom('taskRef', ['taskId']), atom('fileAttachment', ['url', 'name', 'size', 'mime'])]);

const SAMPLE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'evernote', 'sample.enex'), 'utf8');

async function* chunks(s: string | Buffer, size: number) {
  for (let i = 0; i < s.length; i += size) yield s.slice(i, i + size);
}
async function readAll(src: string | Buffer, size = 64 * 1024): Promise<EnexNote[]> {
  const out: EnexNote[] = [];
  for await (const n of readEnex(chunks(src, size))) out.push(n);
  return out;
}

const res = (data: Buffer | string, mime: string, fileName = ''): EnexResource => {
  const b = Buffer.from(data);
  return { hash: crypto.createHash('md5').update(b).digest('hex'), mime, fileName, data: b };
};
const enml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${body}</en-note>`;
const convert = (body: string, extra: Partial<EnexNote> = {}) => {
  const c = convertEnml({ title: 'T', tags: [], resources: [], content: enml(body), ...extra });
  schema.nodeFromJSON(c.doc).check();
  return c;
};
const types = (c: ReturnType<typeof convert>) => c.doc.content!.map((n) => n.type);
const json = (c: ReturnType<typeof convert>) => JSON.stringify(c.doc);
const marksOf = (doc: unknown, text: string) => {
  const found: { text?: string; marks?: { type: string; attrs?: Record<string, unknown> }[] }[] = [];
  JSON.stringify(doc, (_k, v) => (v && typeof v === 'object' && v.type === 'text' ? (found.push(v), v) : v));
  return (found.find((n) => n.text === text)?.marks ?? []).map((m) => m.type);
};

test('the sample export: notes, titles, dates, tags, resources (hashes match <en-media>)', async () => {
  const notes = await readAll(SAMPLE);
  assert.equal(notes.length, 2);
  const [a, b] = notes;
  assert.equal(a.title, 'Weekly sync');
  assert.equal(a.created, '2023-10-05T14:30:00.000Z');
  assert.equal(a.updated, '2023-10-06T09:00:00.000Z');
  assert.deepEqual(a.tags, ['work', 'meetings']);
  assert.deepEqual(a.resources.map((r) => [r.mime, r.fileName]), [['image/png', 'board.png'], ['application/pdf', 'Q4 plan.pdf']]);
  for (const r of a.resources) assert.ok(a.content.includes(`hash="${r.hash}"`), `en-media points at ${r.fileName}`);
  assert.equal(a.error, null);
  // Content as escaped text (no CDATA) is decoded once by the XML reader and once more as HTML by the converter.
  assert.equal(b.title, 'Escaped content');
  assert.equal(b.updated, null);
  assert.match(b.content, /<en-note><div>A plain note with &lt;escaped&gt; text\.<\/div><\/en-note>/);
  assert.match(json(convertEnml(b)), /A plain note with <escaped> text\./);
});

test('chunk boundaries anywhere give the same notes', async () => {
  const whole = await readAll(SAMPLE);
  for (const size of [1, 2, 3, 5, 7, 13, 64, 1000]) {
    const got = await readAll(SAMPLE, size);
    assert.deepEqual(got.map((n) => [n.title, n.content, n.tags, n.resources.map((r) => r.hash)]), whole.map((n) => [n.title, n.content, n.tags, n.resources.map((r) => r.hash)]), `chunks of ${size}`);
  }
  // Bytes split inside a multi-byte UTF-8 character.
  const utf = Buffer.from('<en-export><note><title>Café ✓ 日本</title><content><![CDATA[<en-note>ü</en-note>]]></content></note></en-export>');
  const [n] = await readAll(utf, 1);
  assert.equal(n.title, 'Café ✓ 日本');
  assert.match(n.content, /ü/);
});

test('ENML: headings, marks, links, lists, tables, rule, code block', () => {
  const c = convert(`<h1>Head</h1><h5>Small</h5>
    <div>a <b>bold</b> <i>italic</i> <u>under</u> <s>struck</s> <strike>old</strike> <span style="font-weight:bold">styled</span> <a href="https://example.com/x">link</a></div>
    <ul><li>one<ul><li>nested</li></ul></li></ul><ol><li>first</li></ol>
    <table><tr><th>h</th><td>d</td></tr></table><hr/>
    <div style="-en-codeblock:true;"><div>line 1</div><div>  line 2</div></div>
    <div style="box-sizing:border-box;--en-codeblock:true"><div>other<br/>code</div></div>`);
  assert.deepEqual(types(c), ['heading', 'heading', 'paragraph', 'bulletList', 'orderedList', 'table', 'horizontalRule', 'codeBlock', 'codeBlock']);
  assert.deepEqual(c.doc.content!.slice(0, 2).map((n) => n.attrs?.level), [1, 3]);
  assert.deepEqual(marksOf(c.doc, 'bold'), ['bold']);
  assert.deepEqual(marksOf(c.doc, 'italic'), ['italic']);
  assert.deepEqual(marksOf(c.doc, 'under'), ['underline']);
  assert.deepEqual(marksOf(c.doc, 'struck'), ['strike']);
  assert.deepEqual(marksOf(c.doc, 'old'), ['strike']);
  assert.deepEqual(marksOf(c.doc, 'styled'), ['bold']);
  assert.deepEqual(marksOf(c.doc, 'link'), ['link']);
  assert.match(json(c), /"href":"https:\/\/example.com\/x"/);
  const code = c.doc.content!.filter((n) => n.type === 'codeBlock').map((n) => n.content?.[0]?.text);
  assert.deepEqual(code, ['line 1\n  line 2', 'other\ncode']);
});

test('ENML: <en-todo> lines and Evernote checklists become to-dos (done kept)', () => {
  const c = convert(`<div><en-todo checked="true"/>Done one</div><div><en-todo checked="false"></en-todo>Open one</div>
    <div>Before<br/><en-todo/>First<br/><en-todo checked="true"/>Second</div>
    <ul style="--en-todo:true;"><li style="--en-checked:true;"><div>Listed done</div></li><li style="--en-checked:false;"><div>Listed open</div></li></ul>`);
  assert.deepEqual(c.todos.map((t) => [t.title, t.done]), [['Done one', true], ['Open one', false], ['First', false], ['Second', true], ['Listed done', true], ['Listed open', false]]);
  assert.ok(types(c).filter((t) => t === 'taskRef').length === 6, JSON.stringify(types(c)));
  assert.match(json(c), /Before/, 'text before the first to-do stays a plain line');
});

test('ENML: <en-media> images and attachments point at their resources; unreferenced ones follow the content', () => {
  const png = res('png-bytes', 'image/png', 'pic.png');
  const pdf = res('pdf-bytes', 'application/pdf', 'doc.pdf');
  const extra = res('zip-bytes', 'application/zip', 'more.zip');
  const c = convert(`<div>Look: <en-media hash="${png.hash}" type="image/png"/></div><en-media hash="${pdf.hash.toUpperCase()}" type="application/pdf"/>`, { resources: [png, pdf, extra] });
  assert.deepEqual(c.resources.map((r) => [r.kind, r.url, r.name]), [
    ['image', `evernote-res:${png.hash}`, 'image'],
    ['file', `evernote-res:${pdf.hash}`, 'doc.pdf'],
    ['file', `evernote-res:${extra.hash}`, 'more.zip'],
  ]);
  assert.deepEqual(types(c), ['paragraph', 'image', 'fileAttachment', 'fileAttachment']);
  // An <en-media> whose resource is missing still yields a placeholder (the importer drops it with a warning).
  const missing = convert(`<en-media hash="00000000000000000000000000000000" type="image/jpeg"/>`);
  assert.deepEqual(missing.resources.map((r) => r.kind), ['image']);
});

test('ENML: tags become a first line; <en-crypt> a placeholder; other en-* and unsafe markup are dropped', () => {
  const c = convert(`<div>Body</div><en-crypt hint="h" cipher="AES">c2VjcmV0</en-crypt><en-unknown>gone</en-unknown>
    <script>alert(1)</script><style>p{}</style><iframe src="https://evil.example"></iframe><div onclick="x()">kept text</div>`, { tags: ['work', 'a, b'] });
  assert.equal(c.doc.content![0].content?.[0]?.text, 'Tags: work, a, b');
  const s = json(c);
  assert.ok(s.includes(ENCRYPTED_PLACEHOLDER));
  assert.doesNotMatch(s, /c2VjcmV0|gone|alert|evil\.example|onclick/);
  assert.match(s, /kept text/);
  // No tags: no tags line.
  assert.doesNotMatch(json(convert('<div>x</div>')), /Tags:/);
});

test('title: kept, whitespace collapsed, "Untitled" when empty', async () => {
  const [n] = await readAll('<en-export><note><title>  A\n  title  </title><content><![CDATA[<en-note/>]]></content></note><note><content></content></note></en-export>');
  assert.equal(n.title, 'A title');
  assert.equal(convertEnml(n).title, 'A title');
  const [, empty] = await readAll('<en-export><note><title>x</title><content/></note><note><content></content></note></en-export>');
  assert.equal(convertEnml(empty).title, 'Untitled');
});

test('dates: Evernote format and ISO, junk → null', () => {
  assert.equal(enexDate('20231005T143000Z'), '2023-10-05T14:30:00.000Z');
  assert.equal(enexDate(' 2023-10-05T14:30:00Z '), '2023-10-05T14:30:00.000Z');
  assert.equal(enexDate('20231399T000000Z'), null);
  assert.equal(enexDate('yesterday'), null);
  assert.equal(enexDate('00010101T000000Z'), null);
});

test('XXE: entity declarations and internal DTDs are refused; external DTDs are never fetched; nothing is expanded', async () => {
  const xxe = `<?xml version="1.0"?><!DOCTYPE en-export [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><en-export><note><title>&xxe;</title></note></en-export>`;
  await assert.rejects(readAll(xxe), XmlUnsafe);
  await assert.rejects(readAll(xxe, 3), XmlUnsafe, 'also when the declaration arrives in pieces');
  const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;">]><en-export><note><title>&lol2;</title></note></en-export>`;
  await assert.rejects(readAll(laughs), XmlUnsafe);
  await assert.rejects(readAll(`<!ENTITY x "y"><en-export/>`), XmlUnsafe);
  // Evernote's own header: an external DTD by URL. Fine, and never fetched (nothing here does network I/O).
  const original = globalThis.fetch;
  globalThis.fetch = (() => assert.fail('no network access while reading')) as typeof fetch;
  try {
    const notes = await readAll(SAMPLE);
    assert.equal(notes.length, 2);
  } finally {
    globalThis.fetch = original;
  }
  // Undeclared entities stay as written (never resolved).
  const [n] = await readAll('<en-export><note><title>a &xxe; b &amp; c &#x41;</title><content><![CDATA[<en-note>&xxe;</en-note>]]></content></note></en-export>');
  assert.equal(n.title, 'a &xxe; b & c A');
  assert.equal(decodeXml('&lt;&gt;&amp;&quot;&apos;&#65;&#x42;&nbsp;'), `<>&"'AB&nbsp;`);
  // An entity declared inside ENML content: the HTML parser skips the DOCTYPE and never expands anything.
  const c = convertEnml({ title: 'x', tags: [], resources: [], content: '<!DOCTYPE en-note [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><en-note>&xxe;</en-note>' });
  assert.match(JSON.stringify(c.doc), /&xxe;/);
  assert.doesNotMatch(JSON.stringify(c.doc), /root:/);
});

test('broken files: truncated or runaway markup is an XmlBad (notes before it were already yielded)', async () => {
  const got: string[] = [];
  await assert.rejects(async () => {
    for await (const n of readEnex(chunks('<en-export><note><title>ok</title><content/></note><note><title>cut', 8))) got.push(n.title);
  }, XmlBad);
  assert.deepEqual(got, ['ok']);
  await assert.rejects(readAll('<en-export><note ' + 'a'.repeat(200 * 1024)), XmlBad);
  await assert.rejects(readAll('<en-export><![CDATA[never ends'), XmlBad);
});

test('caps: an oversized note is marked (not fatal), oversized resources are skipped by name', async () => {
  const saved = { ...enexLimits };
  try {
    enexLimits.maxContentChars = 1000;
    enexLimits.maxResourceBytes = 100;
    const big = Buffer.alloc(300, 1).toString('base64');
    const small = Buffer.from('tiny').toString('base64');
    const xml = `<en-export>
      <note><title>Huge</title><content><![CDATA[<en-note>${'x'.repeat(5000)}</en-note>]]></content></note>
      <note><title>Files</title><content><![CDATA[<en-note/>]]></content>
        <resource><data>${big}</data><mime>image/png</mime><resource-attributes><file-name>big.png</file-name></resource-attributes></resource>
        <resource><data>${small}</data><mime>text/plain</mime><resource-attributes><file-name>t.txt</file-name></resource-attributes></resource>
      </note></en-export>`;
    const [huge, files] = await readAll(xml, 97);
    assert.match(huge.error ?? '', /text is larger/);
    assert.equal(huge.content, '');
    assert.equal(files.error, null);
    assert.deepEqual(files.resources.map((r) => r.fileName), ['t.txt']);
    assert.equal(files.resources[0].data.toString(), 'tiny');
    assert.match(files.skippedResources[0], /big\.png \(larger than/);
  } finally {
    Object.assign(enexLimits, saved);
  }
});

test('large and pathological files are read in linear time', async () => {
  const MB = 1024 * 1024;
  const fill = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const wrap = (s: string) => `<en-export><note><title>t</title><content><![CDATA[${s}]]></content></note></en-export>`;
  const cases: Record<string, (size: number) => string> = {
    'many notes': (n) => `<en-export>${fill('<note><title>t</title><created>20231005T143000Z</created><tag>a</tag><content><![CDATA[<en-note><div>x <b>y</b></div><en-todo/>z</en-note>]]></content></note>', n)}</en-export>`,
    'one big note': (n) => wrap(`<en-note>${fill('<div>Some text <b>bold</b> &amp; more</div>', n)}</en-note>`),
    'escaped content': (n) => `<en-export><note><title>t</title><content>${fill('&lt;div&gt;x&amp;amp;&lt;/div&gt;', n)}</content></note></en-export>`,
    'big resource': (n) => `<en-export><note><title>t</title><content/><resource><data>${fill('QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB\n', n)}</data><mime>application/octet-stream</mime></resource></note></en-export>`,
    'ampersands': (n) => `<en-export><note><title>${fill('&&&&&&& ', n)}</title></note></en-export>`,
    'almost CDATA ends': (n) => wrap(fill(']]]]>]>]', n).replace(/]]>/g, ']] >')),
    'deep nesting': (n) => fill('<a>', n),
    'many attributes': (n) => `<en-export>${fill('<x a="1" b=\'>\' c="2"/>', n)}</en-export>`,
    'unterminated tag': (n) => `<en-export><note a="${fill('x', n)}`,
  };
  const once = async (xml: string) => {
    const t0 = performance.now();
    try {
      for await (const note of readEnex(chunks(xml, 256 * 1024))) if (!note.error) convertEnml(note);
    } catch (e) {
      if (!(e instanceof XmlBad)) throw e;
    }
    return performance.now() - t0;
  };
  // Fastest of three runs, so one GC pause or busy CI core cannot decide the ratio.
  const time = async (xml: string) => {
    let best = Infinity;
    for (let k = 0; k < 3; k++) best = Math.min(best, await once(xml));
    return best;
  };
  // Reference: a plain 4 MB export of ordinary notes, which every case is compared with. A fixed number of
  // milliseconds failed on saturated self-hosted runners (8 runners on 20 vCPU, 2026-12-17: "many notes" took
  // 9.8 s at 4 MB while growing linearly); the reference is slowed down just the same.
  const reference = cases['one big note'](4 * MB);
  // Warm up the JIT on a smaller input first, so the first case is not measured cold.
  await time(cases['one big note'](MB / 4));
  let ref = await time(reference);
  const SLOWER = 10; // every case takes at most ~1.1× the reference on a quiet machine, ~2× on CI
  for (const [name, make] of Object.entries(cases)) {
    let small = await time(make(MB));
    let full = await time(make(4 * MB));
    // Shared self-hosted runners (other jobs on the same host): a failing case is measured once more, together with
    // the reference, before it fails.
    if ((small > 50 && full >= 8 * small) || full >= SLOWER * ref) {
      small = await time(make(MB));
      full = await time(make(4 * MB));
      ref = await time(reference);
    }
    // Quadrupling the input about quadruples the time when reading is linear, and sixteen-folds it when it is
    // quadratic. The 8× cut-off leaves room for GC and runner noise (a 2 MB → 4 MB check flaked at 3.3× on CI,
    // where linear growth is only 2×), yet still catches quadratic blowup. Timings under ~50 ms are too noisy
    // to compare, so the ratio is only checked above that.
    if (small > 50) assert.ok(full < 8 * small, `${name}: ${Math.round(small)} ms at 1 MB → ${Math.round(full)} ms at 4 MB`);
    // Catches a pathological case that is slow in itself, not just one that grows: no 4 MB file may take much longer
    // than a plain one of the same size (quadratic reading would take hundreds of times as long).
    assert.ok(full < SLOWER * ref, `${name}: ${Math.round(full)} ms at 4 MB, a plain 4 MB export ${Math.round(ref)} ms`);
  }
});
