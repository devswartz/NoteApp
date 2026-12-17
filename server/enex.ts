// Evernote export (.enex) → notes, and ENML → the editor's ProseMirror JSON. Owner: Import. Used by server/evernote.ts.
//
// An .enex file is XML: <en-export> holds <note>s; each has <title>, <created>/<updated> (20231005T143000Z), <tag>s,
// <content> (ENML, an XHTML dialect, as text, usually in CDATA) and <resource>s (base64 <data>, <mime>, a file name).
// ENML points at a resource with <en-media hash="…">, the MD5 of the resource's bytes.
//
// Safety:
//   - The XML is read by a small streaming tokenizer (XmlStream), never a DOM: memory stays bounded however big the
//     file is, and every step is linear (what is kept between chunks is capped: a tag, a partial entity, "]]>").
//   - No DTD is ever processed and no entity is ever expanded beyond the five XML ones and numeric references: an
//     external DTD (Evernote's own <!DOCTYPE en-export SYSTEM "…">) is skipped unread, never fetched, and a file that
//     declares entities (<!ENTITY …>, the XXE and "billion laughs" vector) is refused outright (XmlUnsafe).
//   - ENML goes through the OneNote importer's tolerant HTML parser (parseHtml) and converter (convertTree), which only
//     emit nodes the editor's schema has; scripts, styles, iframes and event handlers are never read, and URLs are
//     filtered again by sanitizeContent / sanitizeYDoc before anything is stored (server/onenote.ts writeImportedPage).
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { convertTree, IMAGE_EXT, parseHtml, type Converted, type HNode } from './onenoteHtml.ts';
import { MAX_UPLOAD_BYTES } from './routes/files.ts';

// ───────── Streaming XML ─────────

/** The file declares entities or an internal DTD subset: refused (XXE / entity expansion). */
export class XmlUnsafe extends Error {}
/** The file isn't well-formed enough to read on (a runaway tag, a truncated document). */
export class XmlBad extends Error {}

export interface XmlHandler {
  open(name: string, attrs: Record<string, string>): void;
  close(name: string): void;
  /** Character data, already entity-decoded (CDATA as is). Arrives in pieces: one text node can span many calls. */
  text(s: string): void;
}

/** Longest tag, declaration or processing instruction kept while waiting for its ">". */
export const MAX_XML_TAG = 64 * 1024;
const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Only the five predefined entities and numeric references; anything else stays as written (never expanded). */
export function decodeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,8}|#\d{1,8}|lt|gt|amp|quot|apos);/g, (_m, e: string) => {
    if (e[0] !== '#') return XML_ENTITIES[e];
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

function parseXmlAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s"'>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) if (!Object.hasOwn(out, m[1])) out[m[1]] = decodeXml(m[2] ?? m[3] ?? '');
  return out;
}

/**
 * A push tokenizer: write() string chunks, then end(). Calls the handler for start tags, end tags and text.
 * Between chunks it keeps at most one incomplete tag (≤ MAX_XML_TAG, else XmlBad), a few characters of a possible
 * entity or "]]>" / "-->", so a 500 MB file is read in bounded memory and linear time.
 */
export class XmlStream {
  private buf = '';
  private mode: 'text' | 'cdata' | 'comment' = 'text';
  private depth = 0;
  private sawRoot = false;
  constructor(private h: XmlHandler) {}

  write(chunk: string) {
    this.buf = this.buf ? this.buf + chunk : chunk;
    this.pump(false);
  }

  end() {
    this.pump(true);
    if (this.mode !== 'text' || this.buf.trim()) throw new XmlBad('The file ends in the middle of the XML');
    if (this.depth > 0) throw new XmlBad('The file ends before the export does (it may be cut short)');
  }

  private pump(final: boolean) {
    const b = this.buf;
    const n = b.length;
    let i = 0;
    while (i < n) {
      if (this.mode === 'cdata' || this.mode === 'comment') {
        const close = this.mode === 'cdata' ? ']]>' : '-->';
        const e = b.indexOf(close, i);
        if (e < 0) {
          // Hand over all but the last two characters (they could start the terminator).
          const keep = Math.max(i, n - 2);
          if (this.mode === 'cdata' && keep > i) this.h.text(b.slice(i, keep));
          i = keep;
          break;
        }
        if (this.mode === 'cdata' && e > i) this.h.text(b.slice(i, e));
        i = e + 3;
        this.mode = 'text';
        continue;
      }
      const lt = b.indexOf('<', i);
      if (lt < 0) {
        // Text to the end of the buffer; hold back a trailing "&…" that could be an entity cut by the chunk boundary.
        let end = n;
        const amp = b.lastIndexOf('&');
        if (!final && amp >= i && n - amp < 12 && b.indexOf(';', amp) < 0) end = amp;
        if (end > i) this.text(b.slice(i, end));
        i = end;
        break;
      }
      if (lt > i) this.text(b.slice(i, lt));
      i = lt;
      if (n - lt < 9 && !final) break; // not enough to tell "<![CDATA[" from a tag yet
      if (b.startsWith('<![CDATA[', lt)) {
        this.mode = 'cdata';
        i = lt + 9;
        continue;
      }
      if (b.startsWith('<!--', lt)) {
        this.mode = 'comment';
        i = lt + 4;
        continue;
      }
      if (b.startsWith('<!', lt)) {
        const end = this.declarationEnd(b, lt);
        if (end < 0) {
          if (final || n - lt > MAX_XML_TAG) throw new XmlBad('An XML declaration is too long');
          break;
        }
        i = end + 1;
        continue;
      }
      if (b.startsWith('<?', lt)) {
        const e = b.indexOf('?>', lt + 2);
        if (e < 0 || e - lt > MAX_XML_TAG) {
          if (final || n - lt > MAX_XML_TAG) throw new XmlBad('An XML processing instruction is too long');
          break;
        }
        i = e + 2;
        continue;
      }
      const gt = tagEnd(b, lt);
      if (gt < 0) {
        if (final || n - lt > MAX_XML_TAG) throw new XmlBad('An XML tag is too long');
        break;
      }
      this.tag(b.slice(lt + 1, gt));
      i = gt + 1;
    }
    this.buf = i >= n ? '' : b.slice(i);
  }

  /** The ">" ending a <!DOCTYPE …> (or other "<!"), or -1 if it isn't in the buffer. Refuses entity declarations. */
  private declarationEnd(b: string, lt: number): number {
    const limit = Math.min(b.length, lt + MAX_XML_TAG);
    let quote = '';
    for (let k = lt + 2; k < limit; k++) {
      const c = b[k];
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '[') throw new XmlUnsafe('The file has an internal DTD (entity declarations are not allowed)');
      else if (c === '>') {
        if (/^<!ENTITY/i.test(b.slice(lt, lt + 8))) throw new XmlUnsafe('The file declares XML entities (not allowed)');
        return k;
      }
    }
    if (/^<!ENTITY/i.test(b.slice(lt, lt + 8))) throw new XmlUnsafe('The file declares XML entities (not allowed)');
    return -1;
  }

  private text(s: string) {
    if (this.depth > 0) this.h.text(decodeXml(s));
  }

  private tag(inner: string) {
    if (inner[0] === '/') {
      const name = inner.slice(1).trim();
      if (this.depth > 0) {
        this.depth--;
        this.h.close(name);
      }
      return;
    }
    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const m = /^[^\s/>]+/.exec(body);
    if (!m) throw new XmlBad('A malformed XML tag');
    if (this.depth === 0 && this.sawRoot) return; // a second root: ignored
    this.sawRoot = true;
    this.depth++;
    this.h.open(m[0], parseXmlAttrs(body.slice(m[0].length)));
    if (selfClosing) {
      this.depth--;
      this.h.close(m[0]);
    }
  }
}

/** The ">" closing a tag that starts at `lt` (quoted attribute values may hold ">"), or -1. Scans at most MAX_XML_TAG. */
function tagEnd(b: string, lt: number): number {
  const limit = Math.min(b.length, lt + MAX_XML_TAG);
  let quote = '';
  for (let k = lt + 1; k < limit; k++) {
    const c = b.charCodeAt(k);
    if (quote) {
      if (c === quote.charCodeAt(0)) quote = '';
    } else if (c === 34 || c === 39) quote = b[k];
    else if (c === 62) return k;
  }
  return -1;
}

// ───────── ENEX notes ─────────

export interface EnexResource {
  /** MD5 of the bytes, hex: what <en-media hash> names. */
  hash: string;
  mime: string;
  fileName: string;
  data: Buffer;
}
export interface EnexNote {
  title: string;
  /** ISO 8601, or null when missing or unreadable. */
  created: string | null;
  updated: string | null;
  tags: string[];
  content: string;
  resources: EnexResource[];
  /** Resources that weren't kept (too large, unreadable): their file names, for the summary. */
  skippedResources: string[];
  /** Set when the note can't be imported (e.g. its text is too large); the reason, for the summary. */
  error: string | null;
}

/** Caps per note. Mutable only so tests can shrink them. */
export const enexLimits = {
  /** The ENML text of one note. */
  maxContentChars: 8 * 1024 * 1024,
  /** One resource (decoded), the same as a normal upload. */
  maxResourceBytes: MAX_UPLOAD_BYTES,
  /** All resources of one note (decoded). */
  maxNoteResourceBytes: 200 * 1024 * 1024,
  maxResourcesPerNote: 200,
  maxTags: 100,
};

/** "20231005T143000Z" (Evernote's format), or any ISO date → ISO 8601; null for junk. */
export function enexDate(s: string): string | null {
  const t = s.trim();
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(t);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : /^\d{4}-\d{2}-\d{2}T/.test(t) ? new Date(t) : null;
  if (!d || Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1900 || d.getUTCFullYear() > 2200) return null;
  // Date.UTC rolls month 13 / day 99 over (and maps years 0–99 to 19xx): only dates that come back unchanged count.
  if (m && d.toISOString().slice(0, 19).replace(/[-:]/g, '') !== `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}`) return null;
  return d.toISOString();
}

interface Building {
  note: EnexNote;
  content: string[];
  contentChars: number;
  resourceBytes: number;
  res: { b64: string[]; b64Len: number; mime: string; fileName: string; dropped: string | null } | null;
  field: string | null; // the note/resource child whose text is being read
  fieldText: string;
}

/**
 * Builds notes from XmlStream events. Completed notes are pushed to `out`. Elements are matched by their place:
 * en-export > note > title|created|updated|tag|content|resource; resource > data|mime|resource-attributes > file-name.
 */
export function enexHandler(out: EnexNote[]): XmlHandler & { notebookName: string | null } {
  const path: string[] = [];
  let cur: Building | null = null;
  const handler: XmlHandler & { notebookName: string | null } = {
    notebookName: null,
    open(name: string, attrs: Record<string, string>) {
      path.push(name);
      const d = path.length;
      if (d === 1 && name === 'en-export' && attrs.notebook) handler.notebookName = attrs.notebook.slice(0, 100);
      if (d === 2 && name === 'note') {
        cur = { note: { title: '', created: null, updated: null, tags: [], content: '', resources: [], skippedResources: [], error: null }, content: [], contentChars: 0, resourceBytes: 0, res: null, field: null, fieldText: '' };
        return;
      }
      if (!cur) return;
      if (d === 3 && name === 'resource') cur.res = { b64: [], b64Len: 0, mime: '', fileName: '', dropped: null };
      else if (d === 3 && ['title', 'created', 'updated', 'tag'].includes(name)) {
        cur.field = name;
        cur.fieldText = '';
      } else if (d === 4 && cur.res && (name === 'mime' || name === 'data')) cur.field = name;
      else if (d === 5 && cur.res && name === 'file-name' && path[3] === 'resource-attributes') {
        cur.field = 'file-name';
        cur.fieldText = '';
      }
    },
    text(s: string) {
      const c = cur;
      if (!c) return;
      const d = path.length;
      if (d === 3 && path[2] === 'content') {
        if (c.note.error) return;
        c.contentChars += s.length;
        if (c.contentChars > enexLimits.maxContentChars) {
          c.note.error = `its text is larger than ${Math.round(enexLimits.maxContentChars / 1024 / 1024)} MB`;
          c.content = [];
          return;
        }
        c.content.push(s);
        return;
      }
      if (c.res && c.field === 'data' && d === 4) {
        if (c.res.dropped) return;
        const piece = s.replace(/[^A-Za-z0-9+/=]/g, '');
        c.res.b64Len += piece.length;
        const bytes = Math.floor((c.res.b64Len * 3) / 4);
        if (bytes > enexLimits.maxResourceBytes) c.res.dropped = `larger than ${Math.round(enexLimits.maxResourceBytes / 1024 / 1024)} MB`;
        else if (c.resourceBytes + bytes > enexLimits.maxNoteResourceBytes) c.res.dropped = `the note's files are larger than ${Math.round(enexLimits.maxNoteResourceBytes / 1024 / 1024)} MB together`;
        if (c.res.dropped) c.res.b64 = [];
        else c.res.b64.push(piece);
        return;
      }
      if (c.field && c.field !== 'data' && c.fieldText.length < 4096) c.fieldText += s.slice(0, 4096);
    },
    close(name: string) {
      const c = cur;
      const d = path.length;
      path.pop();
      if (!c) return;
      if (d === 2 && name === 'note') {
        c.note.content = c.note.error ? '' : c.content.join('');
        out.push(c.note);
        cur = null;
        return;
      }
      if (d === 3 && name === 'resource' && c.res) {
        const r = c.res;
        c.res = null;
        const label = r.fileName || r.mime || 'a file';
        if (c.note.resources.length >= enexLimits.maxResourcesPerNote) return void c.note.skippedResources.push(`${label} (more than ${enexLimits.maxResourcesPerNote} files in the note)`);
        if (r.dropped) return void c.note.skippedResources.push(`${label} (${r.dropped})`);
        const data = Buffer.from(r.b64.join(''), 'base64');
        if (!data.length) return void c.note.skippedResources.push(`${label} (empty)`);
        c.resourceBytes += data.length;
        c.note.resources.push({ hash: crypto.createHash('md5').update(data).digest('hex'), mime: r.mime.trim().toLowerCase().slice(0, 100), fileName: r.fileName.trim().slice(0, 200), data });
        return;
      }
      if (c.field === name) {
        const v = c.fieldText;
        if (name === 'title' && d === 3) c.note.title = v.replace(/\s+/g, ' ').trim().slice(0, 300);
        else if (name === 'created' && d === 3) c.note.created = enexDate(v);
        else if (name === 'updated' && d === 3) c.note.updated = enexDate(v);
        else if (name === 'tag' && d === 3) {
          const tag = v.replace(/\s+/g, ' ').trim().slice(0, 100);
          if (tag && c.note.tags.length < enexLimits.maxTags && !c.note.tags.includes(tag)) c.note.tags.push(tag);
        } else if (name === 'mime' && c.res) c.res.mime = v;
        else if (name === 'file-name' && c.res) c.res.fileName = v;
        else if (name === 'data') {
          /* the bytes are in c.res */
        }
        c.field = null;
        c.fieldText = '';
      }
    },
  };
  return handler;
}

/**
 * Read an .enex byte stream, yielding notes one at a time (the caller awaits each before more is read). `onBytes`
 * reports progress. Throws XmlUnsafe / XmlBad; notes yielded before that stay valid.
 */
export async function* readEnex(source: AsyncIterable<Buffer | string>, onBytes?: (n: number) => void): AsyncGenerator<EnexNote, { notebookName: string | null }> {
  const notes: EnexNote[] = [];
  const handler = enexHandler(notes);
  const xml = new XmlStream(handler);
  const decoder = new StringDecoder('utf8');
  let first = true;
  for await (const chunk of source) {
    let s = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    onBytes?.(typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length);
    if (first && s.charCodeAt(0) === 0xfeff) s = s.slice(1); // a UTF-8 BOM
    first = false;
    xml.write(s);
    while (notes.length) yield notes.shift()!;
  }
  xml.write(decoder.end());
  xml.end();
  while (notes.length) yield notes.shift()!;
  return { notebookName: handler.notebookName };
}

// ───────── ENML → editor JSON ─────────

/** What an <en-media> or an unreferenced resource points at, in a converted page: `evernote-res:<md5>`. */
export const ENEX_RES = 'evernote-res:';
export const ENCRYPTED_PLACEHOLDER = '[Encrypted Evernote content not imported]';

const el = (tag: string, attrs: Record<string, string> = {}, children: HNode[] = []): HNode => ({ tag, attrs, children });
const txt = (text: string): HNode => ({ tag: '#text', attrs: {}, children: [], text });
const styleHas = (n: HNode, prop: string, value = 'true') => new RegExp(`(^|;)\\s*-{1,2}${prop}\\s*:\\s*${value}\\s*(;|$)`, 'i').test(n.attrs.style ?? '');
const LINE_TAGS = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'pre', 'blockquote']);

/** Text of an Evernote code block, one line per <div>/<p>/<br> (textOf would run the lines together). */
function codeLines(n: HNode): string {
  const lines: string[] = [];
  let line = '';
  const walk = (x: HNode) => {
    if (x.tag === '#text') return void (line += x.text ?? '');
    if (x.tag === 'br') {
      lines.push(line);
      line = '';
      return;
    }
    const isLine = LINE_TAGS.has(x.tag);
    if (isLine && line) {
      lines.push(line);
      line = '';
    }
    x.children.forEach(walk);
    if (isLine) {
      lines.push(line);
      line = '';
    }
  };
  n.children.forEach(walk);
  if (line) lines.push(line);
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.join('\n').replace(/ /g, ' ');
}

/**
 * Rewrite a parsed ENML tree into HTML the converter knows:
 *   en-note → div; en-media → <img>/<object> pointing at `evernote-res:<hash>`; en-crypt → a placeholder line;
 *   <en-todo> lines and Evernote's newer checklists (`--en-todo:true` lists) → OneNote-style to-do blocks
 *   (data-tag="to-do" / "to-do:completed"), which the converter turns into tasks; code blocks
 *   (`-en-codeblock:true`) → <pre>. Other en-* elements are dropped.
 */
function rewrite(n: HNode, res: Map<string, EnexResource>, used: Set<string>): HNode[] {
  if (n.tag === '#text') return [n];
  if (n.tag === 'en-crypt') return [el('p', {}, [txt(ENCRYPTED_PLACEHOLDER)])];
  if (n.tag === 'en-media') return [media(n.attrs.hash ?? '', n.attrs.type ?? '', res, used)];
  if (n.tag === 'en-todo') return [n]; // handled by its parent (splitTodos)
  if (n.tag.startsWith('en-') && n.tag !== 'en-note') return [];
  if (n.tag === 'div' && (styleHas(n, 'en-codeblock') || styleHas(n, 'en-codeblock', '"?true"?'))) {
    return [el('pre', {}, [txt(codeLines(n))])];
  }
  const kids = n.children.flatMap((c) => rewrite(c, res, used));
  const out: HNode = { tag: n.tag === 'en-note' ? 'div' : n.tag, attrs: n.tag === 'en-note' ? {} : n.attrs, children: kids };
  if ((out.tag === 'ul' || out.tag === 'ol') && styleHas(out, 'en-todo')) {
    // Evernote 10 checklists: <ul style="--en-todo:true"><li style="--en-checked:true">…</li></ul>
    for (const li of out.children) {
      if (li.tag !== 'li') continue;
      li.attrs = { ...li.attrs, 'data-tag': styleHas(li, 'en-checked') ? 'to-do:completed' : 'to-do' };
      // The item's text sits in a <div>: unwrap it, so it becomes the task's title (not a line after an empty task).
      const blocks = li.children.filter((c) => !isBlank(c));
      if (blocks.length && (blocks[0].tag === 'div' || blocks[0].tag === 'p')) li.children = [...blocks[0].children, ...blocks.slice(1)];
    }
  }
  return [splitTodos(out)];
}

function media(hash: string, type: string, res: Map<string, EnexResource>, used: Set<string>): HNode {
  const h = hash.trim().toLowerCase();
  const r = res.get(h);
  if (r) used.add(h);
  const mime = (r?.mime || type).toLowerCase().split(';')[0].trim();
  const src = `${ENEX_RES}${h}`;
  if (IMAGE_EXT[mime]) return el('img', { src, 'data-src-type': mime, alt: r?.fileName ?? '' });
  return el('object', { data: src, type: mime, 'data-attachment': r?.fileName || (mime ? `attachment.${mime.split('/')[1] ?? 'bin'}` : 'attachment') });
}

const isBlank = (n: HNode) => (n.tag === '#text' && !/\S/.test(n.text ?? '')) || n.tag === 'br';

/**
 * An element holding <en-todo>s: each to-do starts a new line that runs to the next <en-todo> or <br>. A single to-do
 * at the start makes the element itself the to-do; otherwise the lines become <div>s (the text before the first
 * to-do stays a plain line).
 */
function splitTodos(n: HNode): HNode {
  const idx = n.children.findIndex((c) => c.tag === 'en-todo');
  if (idx < 0) return n;
  const tagOf = (todo: HNode) => (/^true$/i.test(todo.attrs.checked ?? '') ? 'to-do:completed' : 'to-do');
  const todos = n.children.filter((c) => c.tag === 'en-todo').length;
  if (todos === 1 && n.children.slice(0, idx).every(isBlank) && n.tag !== 'ul' && n.tag !== 'ol' && n.tag !== 'table') {
    return { ...n, attrs: { ...n.attrs, 'data-tag': tagOf(n.children[idx]) }, children: n.children.slice(idx + 1) };
  }
  const lines: HNode[] = [];
  let line: HNode[] = [];
  let todo: HNode | null = null;
  const flush = () => {
    if (todo || line.some((c) => !isBlank(c))) lines.push(el('div', todo ? { 'data-tag': tagOf(todo) } : {}, line));
    line = [];
    todo = null;
  };
  for (const c of n.children) {
    if (c.tag === 'en-todo') {
      flush();
      todo = c;
    } else if (c.tag === 'br' && todo) flush();
    else line.push(c);
  }
  flush();
  return { ...n, children: lines };
}

/** One note → a converted page. Pages have no tags in Notivelo, so the note's tags become a "Tags: a, b" first line. */
export function convertEnml(note: Pick<EnexNote, 'title' | 'content' | 'tags' | 'resources'>): Converted {
  const res = new Map(note.resources.map((r) => [r.hash, r]));
  const used = new Set<string>();
  const parsed = parseHtml(note.content);
  // The <en-note> element (parseHtml skips the <?xml?> and <!DOCTYPE> before it; anything outside it is kept too).
  const body = el('div', {}, parsed.children.flatMap((c) => rewrite(c, res, used)));
  // Resources no <en-media> points at are still the note's files: they follow its content.
  for (const r of note.resources) if (!used.has(r.hash)) body.children.push(el('div', {}, [media(r.hash, r.mime, res, used)]));
  if (note.tags.length) body.children.unshift(el('p', {}, [txt(`Tags: ${note.tags.join(', ')}`)]));
  return convertTree(el('#root', {}, [body]), note.title);
}
