// OneNote page HTML (from Microsoft Graph) → the editor's ProseMirror JSON, and JSON → Yjs.
// Owner: Import. Used by server/onenote.ts.
//
// The HTML is untrusted. Nothing from it is ever passed through as HTML: a small tolerant parser
// builds a tree, and the converter emits ONLY node and mark types that exist in the client editor's
// schema (src/editor/NoteEditor.tsx → documentExtensions), with the content rules that schema
// enforces (list items start with a paragraph, table cells hold blocks, images and file cards are
// blocks). Scripts, styles, iframes, forms and event-handler attributes are simply never read.
// URLs are filtered again by sanitizeContent / sanitizeYDoc (shared/urls.ts) before anything is stored.
import * as Y from 'yjs';

// ───────── A tiny HTML tree parser ─────────

export interface HNode {
  tag: string; // lower-case tag name, '#text' for text
  attrs: Record<string, string>;
  children: HNode[];
  text?: string;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'object']);
/** Elements whose content is never read (raw text or active content). */
const SKIP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'svg', 'math', 'form', 'button', 'select', 'textarea', 'input', 'head', 'frameset', 'frame', 'canvas', 'video', 'audio']);
/** Opening one of these closes an open <p>. */
const CLOSES_P = new Set(['p', 'div', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'hr']);

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', copy: '©', reg: '®', trade: '™', euro: '€' };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,32});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const k = m[1].toLowerCase();
    if (!Object.hasOwn(out, k)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** Append without spreading (a spread of a very long array overflows the call stack). */
function pushAll<T>(to: T[], from: T[]): void {
  for (const x of from) to.push(x);
}

/** The largest number (0 for none), without spreading a possibly very long array into Math.max. */
function maxOf(xs: number[]): number {
  let m = 0;
  for (const x of xs) if (x > m) m = x;
  return m;
}

/** Deepest element nesting kept; deeper elements are flattened into their ancestor (their text and images stay). */
export const MAX_DEPTH = 256;
/** Longest tag (from "<" to ">") read as markup; a longer one is treated as text. */
const MAX_TAG = 8000;

/**
 * Parse HTML into a tree. Never throws; malformed markup gives a best-effort tree.
 * Linear in the input: a single forward scan with indexOf (the next ">" is found once and reused), nesting
 * capped at MAX_DEPTH, and a close tag with no open match is dropped in O(1) via per-tag open counts.
 */
export function parseHtml(html: string): HNode {
  const root: HNode = { tag: '#root', attrs: {}, children: [] };
  const stack: HNode[] = [root];
  const open = new Map<string, number>(); // tag → how many are on the stack
  const top = () => stack[stack.length - 1];
  const truncate = (i: number) => {
    for (let k = stack.length - 1; k >= i; k--) open.set(stack[k].tag, open.get(stack[k].tag)! - 1);
    stack.length = i;
  };
  /** Close the innermost open `tag` (not crossing `stopAt`). Bounded by MAX_DEPTH. */
  const popTo = (tag: string, stopAt: string[] = []) => {
    if (!open.get(tag)) return false;
    for (let i = stack.length - 1; i > 0; i--) {
      if (stopAt.includes(stack[i].tag)) return false;
      if (stack[i].tag === tag) {
        truncate(i);
        return true;
      }
    }
    return false;
  };
  const text = (s: string) => {
    if (s) top().children.push({ tag: '#text', attrs: {}, children: [], text: decodeEntities(s) });
  };
  const n = html.length;
  let i = 0;
  let gt = -1; // the next ">" at or after the current "<" (cached: never searched twice)
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    text(html.slice(i, lt));
    if (html.startsWith('<!--', lt)) {
      const e = html.indexOf('-->', lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (gt < lt) gt = html.indexOf('>', lt);
    if (gt < 0) {
      i = lt;
      break; // no ">" anywhere after this: the rest is text
    }
    const c = html.charCodeAt(lt + 1);
    const isLetter = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    const isMarkup = isLetter || c === 47 /* / */ || c === 33 /* ! */ || c === 63; /* ? */
    if (!isMarkup || gt - lt > MAX_TAG) {
      text('<'); // "a < b", or an absurdly long "tag": plain text
      i = lt + 1;
      continue;
    }
    const inner = html.slice(lt + 1, gt);
    i = gt + 1;
    if (c === 33 || c === 63) continue; // doctype, CDATA, processing instruction
    if (c === 47) {
      const m = /^\/\s*([a-zA-Z][\w:-]{0,64})\s*$/.exec(inner);
      if (m) popTo(m[1].toLowerCase());
      continue;
    }
    const m = /^([a-zA-Z][\w:-]{0,64})(?=[\s/]|$)/.exec(inner);
    if (!m) {
      text(`<${inner}>`);
      continue;
    }
    const tag = m[1].toLowerCase();
    let rawAttrs = inner.slice(m[1].length);
    const selfClosing = /\/\s*$/.test(rawAttrs);
    if (selfClosing) rawAttrs = rawAttrs.replace(/\/\s*$/, '');
    if (SKIP.has(tag)) {
      // Skip everything up to the matching close tag (raw text: a "<" inside a script isn't markup).
      if (!selfClosing && !VOID.has(tag)) {
        const close = new RegExp(`</\\s*${tag}\\s*>`, 'ig');
        close.lastIndex = i;
        const e = close.exec(html);
        i = e ? close.lastIndex : n;
      }
      continue;
    }
    // Implied end tags.
    if (CLOSES_P.has(tag)) popTo('p', ['td', 'th', 'li', 'blockquote', 'div']);
    if (tag === 'li') popTo('li', ['ul', 'ol', 'table']);
    if (tag === 'td' || tag === 'th') popTo('td', ['tr', 'table']) || popTo('th', ['tr', 'table']);
    if (tag === 'tr') popTo('tr', ['table']);
    const leaf = selfClosing || VOID.has(tag);
    if (!leaf && stack.length > MAX_DEPTH) continue; // too deep: flatten (its content goes to the current element)
    const node: HNode = { tag, attrs: parseAttrs(rawAttrs), children: [] };
    top().children.push(node);
    if (!leaf) {
      stack.push(node);
      open.set(tag, (open.get(tag) ?? 0) + 1);
    }
  }
  text(html.slice(i));
  return root;
}

export function findAll(n: HNode, tag: string, out: HNode[] = []): HNode[] {
  for (const c of n.children) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}
export function textOf(n: HNode): string {
  return n.tag === '#text' ? (n.text ?? '') : n.children.map(textOf).join('');
}

// ───────── HTML tree → ProseMirror JSON ─────────

export interface Mark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface PMNode {
  type: string;
  attrs?: Record<string, unknown>;
  marks?: Mark[];
  content?: PMNode[];
  text?: string;
  [k: string]: unknown;
}

/** What the converter found that needs work outside it (downloads, tasks). */
export interface Resource {
  /** Placeholder key, written into the node's url/src until the file is stored. */
  key: string;
  kind: 'image' | 'file';
  url: string;
  /** Declared MIME type (data-src-type / type), untrusted. */
  type: string;
  name: string;
  alt?: string;
}
export interface Todo {
  key: string;
  title: string;
  done: boolean;
}
type DocNode = PMNode & { type: 'doc'; content: PMNode[] };
/** One box of a canvas page: geometry in page pixels (already clamped) and its content. */
export interface ConvertedBox {
  x: number;
  y: number;
  w: number;
  z: number;
  doc: DocNode;
}
export interface Converted {
  title: string;
  /** 'canvas' when the page has absolutely positioned top-level outlines (then `boxes` holds them). */
  kind: 'document' | 'canvas';
  /** A document page's content; for a canvas, every box joined in reading order (for callers that want one doc). */
  doc: DocNode;
  /** Canvas pages only, in document order (z follows it); empty for documents. */
  boxes: ConvertedBox[];
  resources: Resource[];
  todos: Todo[];
}

/** Placeholders the caller replaces: `onenote-res:<n>` (src/url) and `onenote-todo:<n>` (taskRef.taskId). */
export const RES_PREFIX = 'onenote-res:';
export const TODO_PREFIX = 'onenote-todo:';
/** Raster image types shown as pictures; any other "image" becomes a file card. */
export const IMAGE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif' };

const MARK_ORDER = ['link', 'bold', 'italic', 'strike', 'underline', 'textStyle', 'highlight'];
const INLINE_MARK: Record<string, string> = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', cite: 'italic', u: 'underline', ins: 'underline', s: 'strike', strike: 'strike', del: 'strike' };
const BLOCK_CONTAINERS = new Set(['#root', 'html', 'body', 'div', 'section', 'article', 'main', 'header', 'footer', 'nav', 'aside', 'figure', 'center', 'dl', 'dd', 'dt', 'tbody', 'thead', 'tfoot', 'caption', 'details', 'summary', 'fieldset']);
const MAX_TITLE = 500;

/** data-tag="to-do" / "to-do:completed" (OneNote allows several tags, comma-separated). */
function todoTag(n: HNode): 'open' | 'done' | null {
  const tags = (n.attrs['data-tag'] ?? '').split(',').map((t) => t.trim().toLowerCase());
  if (tags.includes('to-do:completed')) return 'done';
  if (tags.includes('to-do')) return 'open';
  return null;
}

function styleMarks(style: string | undefined): string[] {
  if (!style) return [];
  const s = style.toLowerCase().replace(/\s+/g, '');
  const out: string[] = [];
  if (/font-weight:(bold|[6-9]00)/.test(s)) out.push('bold');
  if (/font-style:italic/.test(s)) out.push('italic');
  if (/text-decoration[^;]*underline/.test(s)) out.push('underline');
  if (/text-decoration[^;]*line-through/.test(s)) out.push('strike');
  return out;
}

// ───────── CSS colours → the editor's palette (shared/colors.ts) ─────────

const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', maroon: '#800000', orange: '#ffa500', yellow: '#ffff00', olive: '#808000', lime: '#00ff00', green: '#008000',
  aqua: '#00ffff', cyan: '#00ffff', teal: '#008080', blue: '#0000ff', navy: '#000080', fuchsia: '#ff00ff', magenta: '#ff00ff', purple: '#800080', pink: '#ffc0cb',
  gray: '#808080', grey: '#808080', silver: '#c0c0c0', brown: '#a52a2a', gold: '#ffd700', darkred: '#8b0000', darkblue: '#00008b', darkgreen: '#006400',
};

/** "#1F4E79", "#fc0", "rgb(31, 78, 121)" or a colour name → [r, g, b], or null (inherit, transparent, windowtext, junk). */
function parseColor(v: string): [number, number, number] | null {
  const t = v.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(t);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/.exec(t);
  if (rgb) return [Math.min(255, +rgb[1]), Math.min(255, +rgb[2]), Math.min(255, +rgb[3])];
  const named = NAMED_COLORS[t];
  return named ? parseColor(named) : null;
}

/**
 * The palette colour nearest an arbitrary one, or null when it is "no colour": black or near-black text, white or
 * near-white paper. Greys keep gray. Hue picks the name (OneNote's dark blues and teals are blue).
 */
export function paletteColor(value: string, kind: 'text' | 'highlight'): string | null {
  const rgb = parseColor(value);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((x) => x / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (kind === 'text' ? l < 0.16 : l > 0.94) return null; // black text / white background are the defaults
  if (kind === 'text' && l > 0.94) return null;
  if (sat < 0.18) return 'gray';
  let h = d === 0 ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 345) return 'red';
  if (h < 42) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 170) return 'green';
  if (h < 262) return 'blue';
  if (h < 300) return 'purple';
  return 'pink';
}

/** Text colour and highlight marks from an element's inline style (and legacy attributes). */
function colorMarks(n: HNode): Mark[] {
  const st = styleProps(n.attrs.style);
  const out: Mark[] = [];
  const fg = st.get('color') ?? (n.tag === 'font' ? n.attrs.color : undefined);
  const text = fg ? paletteColor(fg, 'text') : null;
  if (text) out.push({ type: 'textStyle', attrs: { color: text } });
  const bg = st.get('background-color') ?? st.get('background');
  const hl = bg ? paletteColor(bg.split(/\s+/).find((x) => parseColor(x)) ?? bg, 'highlight') : null;
  if (hl) out.push({ type: 'highlight', attrs: { color: hl } });
  else if (n.tag === 'mark') out.push({ type: 'highlight', attrs: { color: 'yellow' } });
  return out;
}

const addMark = (marks: Mark[], m: Mark): Mark[] => {
  const rest = marks.filter((x) => x.type !== m.type);
  return [...rest, m].sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
};

class Converter {
  resources: Resource[] = [];
  todos: Todo[] = [];
  /** A to-do's nested blocks become the notes under its task block (AI writes) instead of following it (OneNote import). */
  private todoSeq = 0;
  constructor(private nestTodoNotes = false) {}

  private resource(kind: Resource['kind'], url: string, type: string, name: string, alt?: string): string {
    const key = `${RES_PREFIX}${this.resources.length}`;
    this.resources.push({ key, kind, url, type, name, alt });
    return key;
  }

  /** Block content of a container element's children. */
  blocks(children: HNode[]): PMNode[] {
    const out: PMNode[] = [];
    let inline: PMNode[] = [];
    const flush = () => {
      const content = trimInline(inline);
      inline = [];
      if (content.length) out.push({ type: 'paragraph', content });
    };
    for (const c of children) {
      if (this.isBlock(c)) {
        flush();
        pushAll(out, this.block(c));
      } else {
        // Whitespace between blocks isn't a paragraph.
        if (c.tag === '#text' && !inline.length && !/\S/.test(c.text ?? '')) continue;
        this.inline(c, [], inline, (b) => {
          flush();
          out.push(b);
        });
      }
    }
    flush();
    return out;
  }

  private isBlock(n: HNode): boolean {
    return n.tag !== '#text' && (BLOCK_CONTAINERS.has(n.tag) || ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'table', 'tr', 'pre', 'blockquote', 'hr'].includes(n.tag));
  }

  /** One block-level element → zero or more blocks. */
  private block(n: HNode): PMNode[] {
    const todo = todoTag(n);
    if (todo && n.tag !== 'ul' && n.tag !== 'ol' && n.tag !== 'table') return this.todo(n, todo === 'done');
    switch (n.tag) {
      case 'p':
        return this.textblock(n, { type: 'paragraph' }, true);
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        return this.textblock(n, { type: 'heading', attrs: { level: Math.min(3, Number(n.tag[1])) } }, false);
      case 'ul':
      case 'ol':
        return this.list(n);
      case 'li': // a stray <li> outside a list
        return this.list({ tag: 'ul', attrs: {}, children: [n] });
      case 'table':
        return this.table(n);
      case 'tr':
        return this.table({ tag: 'table', attrs: {}, children: [n] });
      case 'pre': {
        const text = textOf(n).replace(/\r\n?/g, '\n').replace(/\n$/, '');
        return [{ type: 'codeBlock', attrs: { language: null }, ...(text ? { content: [{ type: 'text', text }] } : {}) }];
      }
      case 'blockquote': {
        const inner = this.blocks(n.children);
        return [{ type: 'blockquote', content: inner.length ? inner : [{ type: 'paragraph' }] }];
      }
      case 'hr':
        return [{ type: 'horizontalRule' }];
      default:
        return this.blocks(n.children);
    }
  }

  /** A paragraph or heading; images/attachments inside it are hoisted out as their own blocks. */
  private textblock(n: HNode, wrapper: PMNode, keepEmpty: boolean): PMNode[] {
    const out: PMNode[] = [];
    let inline: PMNode[] = [];
    let emitted = false;
    const flush = (final: boolean) => {
      const content = trimInline(inline);
      inline = [];
      if (content.length || (final && keepEmpty && !emitted)) {
        out.push({ ...wrapper, ...(content.length ? { content } : {}) });
        emitted = true;
      }
    };
    // The block's own style (a heading's colour, a paragraph set in italics) applies to all its text.
    let base: Mark[] = [];
    for (const st of styleMarks(n.attrs.style)) if (!(wrapper.type === 'heading' && st === 'bold')) base = addMark(base, { type: st });
    for (const m of colorMarks(n)) base = addMark(base, m);
    for (const c of n.children) {
      if (this.isBlock(c)) {
        flush(false);
        pushAll(out, this.block(c));
        emitted = true;
      } else
        this.inline(c, base, inline, (b) => {
          flush(false);
          out.push(b);
          emitted = true;
        });
    }
    flush(true);
    return out;
  }

  private inline(n: HNode, marks: Mark[], out: PMNode[], hoist: (b: PMNode) => void) {
    if (n.tag === '#text') {
      const text = (n.text ?? '').replace(/[\s ]+/g, (w) => (w.includes(' ') && !/[^\S ]/.test(w) ? w : ' '));
      if (text) out.push({ type: 'text', text, ...(marks.length ? { marks } : {}) });
      return;
    }
    if (n.tag === 'br') return void out.push({ type: 'hardBreak' });
    if (n.tag === 'img') return void this.image(n, hoist);
    if (n.tag === 'object') return void this.object(n, hoist);
    if (this.isBlock(n)) {
      for (const b of this.block(n)) hoist(b);
      return;
    }
    let next = marks;
    if (INLINE_MARK[n.tag]) next = addMark(next, { type: INLINE_MARK[n.tag] });
    for (const s of styleMarks(n.attrs.style)) next = addMark(next, { type: s });
    for (const m of colorMarks(n)) next = addMark(next, m);
    if (n.tag === 'a' && n.attrs.href) next = addMark(next, { type: 'link', attrs: { href: n.attrs.href, target: '_blank', rel: 'noopener noreferrer nofollow' } });
    if (todoTag(n)) {
      // A to-do tag on an inline element (rare): treat it like a to-do block.
      for (const b of this.todo(n, todoTag(n) === 'done')) hoist(b);
      return;
    }
    for (const c of n.children) this.inline(c, next, out, hoist);
  }

  private image(n: HNode, emit: (b: PMNode) => void) {
    const url = n.attrs['data-fullres-src'] || n.attrs.src || '';
    const type = (n.attrs['data-fullres-src'] ? n.attrs['data-fullres-src-type'] : n.attrs['data-src-type']) || n.attrs['data-src-type'] || '';
    if (!url) return;
    const alt = (n.attrs.alt ?? '').slice(0, 500);
    const key = this.resource('image', url, type, 'image', alt);
    emit({ type: 'image', attrs: { src: key, alt: alt || null, title: null } });
  }

  private object(n: HNode, emit: (b: PMNode) => void) {
    const url = n.attrs.data || '';
    if (!url) return;
    const name = (n.attrs['data-attachment'] || 'attachment').slice(0, 200);
    const key = this.resource('file', url, n.attrs.type ?? '', name);
    emit({ type: 'fileAttachment', attrs: { url: key, name, size: 0, mime: '' } });
  }

  /** A to-do paragraph/item → a taskRef block (the title is its text); its images and nested blocks follow it. */
  private todo(n: HNode, done: boolean): PMNode[] {
    const extra: PMNode[] = [];
    const inline: PMNode[] = [];
    for (const c of n.children) {
      if (this.isBlock(c) && (c.tag === 'ul' || c.tag === 'ol' || c.tag === 'table' || todoTag(c))) pushAll(extra, this.block(c));
      else this.inline(c, [], inline, (b) => extra.push(b));
    }
    const title = inline.map((x) => (x.type === 'text' ? x.text : ' ')).join('').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || 'To-do';
    const key = `${TODO_PREFIX}${this.todoSeq++}`; // not todos.length: plainChecks takes some back out
    this.todos.push({ key, title, done });
    if (this.nestTodoNotes && extra.length) return [{ type: 'taskRef', attrs: { taskId: key }, content: this.plainChecks(extra) }];
    return [{ type: 'taskRef', attrs: { taskId: key } }, ...extra];
  }

  /**
   * In a task's notes, to-dos are a plain checklist, not tasks (a packing list under "Pack for the trip" never
   * fills the Tasks views): runs of to-do blocks become checklist items, and their placeholders are dropped.
   */
  private plainChecks(nodes: PMNode[]): PMNode[] {
    const out: PMNode[] = [];
    let run: PMNode[] = [];
    const flush = () => {
      if (run.length) out.push({ type: 'taskList', content: run });
      run = [];
    };
    for (const n of nodes) {
      const key = n.type === 'taskRef' ? String(n.attrs?.taskId ?? '') : '';
      const i = key ? this.todos.findIndex((t) => t.key === key) : -1;
      if (i < 0) {
        flush();
        out.push(n.content ? { ...n, content: this.plainChecks(n.content) } : n);
        continue;
      }
      const [todo] = this.todos.splice(i, 1);
      const title: PMNode = todo.title ? { type: 'paragraph', content: [{ type: 'text', text: todo.title }] } : { type: 'paragraph' };
      run.push({ type: 'taskItem', attrs: { checked: todo.done }, content: [title, ...this.plainChecks(n.content ?? [])] });
    }
    flush();
    return out;
  }

  /** ul/ol → lists. A to-do item can't live inside a list item (taskRef isn't allowed first), so it splits the list. */
  private list(n: HNode): PMNode[] {
    const type = n.tag === 'ol' ? 'orderedList' : 'bulletList';
    const out: PMNode[] = [];
    let items: PMNode[] = [];
    const flush = () => {
      if (items.length) out.push({ type, ...(type === 'orderedList' ? { attrs: { start: 1, type: null } } : {}), content: items });
      items = [];
    };
    for (const c of n.children) {
      if (c.tag === '#text') continue;
      if (c.tag === 'ul' || c.tag === 'ol') {
        // A nested list directly in a list: attach it to the previous item.
        const nested = this.list(c);
        if (items.length) pushAll(items[items.length - 1].content!, nested);
        else {
          flush();
          pushAll(out, nested);
        }
        continue;
      }
      if (todoTag(c)) {
        flush();
        pushAll(out, this.todo(c, todoTag(c) === 'done'));
        continue;
      }
      const inner = c.tag === 'li' ? this.blocks(c.children) : this.blocks([c]);
      if (!inner.length && c.tag !== 'li') continue;
      if (inner[0]?.type !== 'paragraph') inner.unshift({ type: 'paragraph' });
      items.push({ type: 'listItem', content: inner });
    }
    flush();
    return out;
  }

  private table(n: HNode): PMNode[] {
    const rows: HNode[] = [];
    const collect = (x: HNode) => {
      for (const c of x.children) {
        if (c.tag === 'tr') rows.push(c);
        else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') collect(c);
      }
    };
    collect(n);
    // <colgroup><col style="width:…"> (or <col width>): one width per column, spans counted. A cell's own width wins.
    const colWidths: (number | undefined)[] = [];
    for (const g of n.children.filter((c) => c.tag === 'colgroup' || c.tag === 'col')) {
      for (const col of g.tag === 'col' ? [g] : g.children.filter((c) => c.tag === 'col')) {
        const w = cssPx(styleProps(col.attrs.style).get('width')) ?? cssPx(col.attrs.width);
        for (let i = 0; i < Math.max(1, Math.min(50, Number(col.attrs.span) || 1)); i++) colWidths.push(w);
      }
    }
    const out: PMNode[] = [];
    for (const r of rows) {
      const cells = r.children.filter((c) => c.tag === 'td' || c.tag === 'th');
      if (!cells.length) continue;
      let col = 0;
      out.push({
        type: 'tableRow',
        content: cells.map((c) => {
          const at = col;
          col += Math.max(1, Math.min(50, Number(c.attrs.colspan) || 1));
          const inner = this.blocks(c.children);
          // Empty paragraphs at the end of a cell only make its row taller.
          while (inner.length > 1 && inner[inner.length - 1].type === 'paragraph' && !inner[inner.length - 1].content?.length) inner.pop();
          const span = (v: string | undefined) => Math.max(1, Math.min(50, Number(v) || 1));
          // OneNote gives each cell its width: keep it, so the table is as wide as it was (a lone cell only).
          const width = cssPx(styleProps(c.attrs.style).get('width')) ?? cssPx(c.attrs.width) ?? colWidths[at];
          const colwidth = span(c.attrs.colspan) === 1 && width !== undefined ? [clamp(width, MIN_CELL_W, MAX_CELL_W)] : null;
          return { type: c.tag === 'th' ? 'tableHeader' : 'tableCell', attrs: { colspan: span(c.attrs.colspan), rowspan: span(c.attrs.rowspan), colwidth }, content: inner.length ? inner : [{ type: 'paragraph' }] };
        }),
      });
    }
    fitColumns(out);
    return out.length ? [{ type: 'table', content: out }] : [];
  }
}

/**
 * OneNote sizes a table's columns to their content, and its HTML does not always say how wide they came out. With no
 * width given anywhere in the table, give each column one that fits its longest line (about 7px a character plus
 * padding, 40 to 360px), shrunk together to the default outline width if the table would be wider; otherwise the
 * editor splits the width equally, and a short ID column ends up as wide as the description beside it.
 */
function fitColumns(out: PMNode[]) {
  const cellsOf = out.map((r) => r.content ?? []);
  if (!cellsOf.length || cellsOf.some((cs) => cs.some((c) => c.attrs?.colwidth || Number(c.attrs?.colspan) !== 1 || Number(c.attrs?.rowspan) !== 1))) return;
  const cols = maxOf(cellsOf.map((cs) => cs.length));
  if (cols < 2 || cols > 12 || cellsOf.some((cs) => cs.length !== cols)) return;
  const longest = (cell: PMNode) => maxOf((cell.content ?? []).flatMap((block) => jsonText(block).split(NL).map((line) => line.length)));
  const fit = Array.from({ length: cols }, (_, i) => clamp(maxOf(cellsOf.map((cs) => longest(cs[i]))) * 7 + 18, 40, 360));
  const total = fit.reduce((a, b) => a + b, 0);
  const scale = total > DEFAULT_W ? DEFAULT_W / total : 1;
  cellsOf.forEach((cs) => cs.forEach((c, i) => ((c.attrs as Record<string, unknown>).colwidth = [Math.max(MIN_CELL_W, Math.round(fit[i] * scale))])));
}

const NL = String.fromCharCode(10);

/** The text of a block's content, for measuring. */
function jsonText(n: PMNode): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return NL;
  return (n.content ?? []).map(jsonText).join('');
}

/** Trim leading/trailing spaces of an inline run and merge adjacent text with the same marks. */
function trimInline(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (n.type === 'text' && prev?.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(n.marks ?? [])) prev.text += n.text!;
    else out.push({ ...n });
  }
  // Collapse a space that follows a space across mark boundaries.
  for (let i = 1; i < out.length; i++) if (out[i].type === 'text' && out[i - 1].type === 'text' && out[i - 1].text!.endsWith(' ') && out[i].text!.startsWith(' ')) out[i].text = out[i].text!.slice(1);
  if (out[0]?.type === 'text') out[0].text = out[0].text!.replace(/^ +/, '');
  const l = out[out.length - 1];
  if (l?.type === 'text') l.text = l.text!.replace(/ +$/, '');
  const kept = out.filter((n) => n.type !== 'text' || n.text);
  // OneNote pads empty cells and blank lines with &nbsp; or <br>. Kept as text or a line break they make the line two
  // lines tall (a row of an empty table came out three times too high): a paragraph with nothing visible is simply empty.
  if (kept.every((n) => n.type === 'hardBreak' || (n.type === 'text' && !/\S/.test(n.text ?? '')))) return [];
  // A line break closing a paragraph only adds an empty line after it.
  while (kept[kept.length - 1]?.type === 'hardBreak') kept.pop();
  return kept;
}

/** The <title> text, found with indexOf (a regex here could be quadratic on many unclosed "<title"). */
function titleOf(html: string): string {
  const lower = html.slice(0, 64 * 1024).toLowerCase(); // <title> is in <head>, at the top
  const a = lower.indexOf('<title');
  const b = a < 0 ? -1 : lower.indexOf('>', a);
  const c = b < 0 ? -1 : lower.indexOf('</title', b);
  return c < 0 ? '' : html.slice(b + 1, c);
}

/** Convert one OneNote page. `fallbackTitle` is used when the HTML has no <title>. */
export function convertOneNotePage(html: string, fallbackTitle = '', opts: { nestTodoNotes?: boolean } = {}): Converted {
  const root = parseHtml(html);
  // <title> is inside <head>, which the parser skips, so read it directly.
  const t = fallbackTitle ? '' : titleOf(html);
  return convertTree(root, fallbackTitle || decodeEntities(t), opts);
}

/**
 * Convert an already parsed (and possibly rewritten) tree. The Evernote import (server/enex.ts) parses ENML
 * with parseHtml, maps its en-* elements onto the HTML this converter knows, then calls this.
 */
export function convertTree(root: HNode, rawTitle: string, opts: { nestTodoNotes?: boolean } = {}): Converted {
  const title = rawTitle.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Untitled';
  const body = findAll(root, 'body')[0] ?? root;
  const c = new Converter(!!opts.nestTodoNotes);
  const asDoc = (content: PMNode[]): DocNode => ({ type: 'doc', content: content.length ? content : [{ type: 'paragraph' }] });
  const boxes = canvasBoxes(c, body.children);
  if (!boxes) return { title, kind: 'document', doc: asDoc(c.blocks(body.children)), boxes: [], resources: c.resources, todos: c.todos };
  const joined = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z).flatMap((b) => b.doc.content);
  return { title, kind: 'canvas', doc: asDoc(joined), boxes, resources: c.resources, todos: c.todos };
}

// ───────── Positioned outlines → canvas boxes ─────────
// Graph returns a OneNote page as `<body data-absolute-enabled="true">` with each outline a top-level
// `<div style="position:absolute;left:48px;top:115px;width:624px">`; images and attachments can also sit
// directly in the body, absolutely positioned (`<img style="position:absolute;left:…;top:…;width:…">`).
// Only direct children of <body> count: OneNote doesn't nest positioned elements.

/** Page coordinates are clamped to [0, MAX_COORD]; widths to [MIN_BOX_W, MAX_BOX_W]. */
export const MAX_COORD = 50_000;
export const MIN_BOX_W = 40;
export const MAX_BOX_W = 4000;
/** More positioned outlines than this: the rest join the box of unpositioned content. */
export const MAX_BOXES = 200;
const DEFAULT_X = 48;
const DEFAULT_Y = 48;
const DEFAULT_W = 624; // OneNote's default outline width
const GAP = 24;
/** A table cell's width, from OneNote's per-cell widths, is kept within these. */
const MIN_CELL_W = 24;
const MAX_CELL_W = 1200;

/** A CSS length in px (or pt, or unitless) → px; anything else (%, em, calc(), junk) → undefined. */
function cssPx(v: string | undefined): number | undefined {
  const m = /^\s*(-?\d{1,12}(?:\.\d{1,6})?)\s*(px|pt|in|cm|mm|pc)?\s*$/i.exec(v ?? '');
  if (!m) return undefined;
  const PX: Record<string, number> = { pt: 4 / 3, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16 };
  const n = Number(m[1]) * (PX[m[2]?.toLowerCase() ?? ''] ?? 1);
  return Number.isFinite(n) ? n : undefined;
}

/** The declarations of an inline style (first 4 KB only; later ones win, as in CSS). */
function styleProps(style: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const decl of (style ?? '').slice(0, 4096).split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) out.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim());
  }
  return out;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));

/** Geometry of a top-level element, or null when it isn't absolutely positioned. */
function positioned(n: HNode): { x: number; y: number; w: number; h?: number } | null {
  if (n.tag === '#text') return null;
  const st = styleProps(n.attrs.style);
  if ((st.get('position') ?? '').toLowerCase() !== 'absolute') return null;
  const w = cssPx(st.get('width')) ?? cssPx(n.attrs.width);
  const h = cssPx(st.get('height')) ?? cssPx(n.attrs.height);
  return {
    x: clamp(cssPx(st.get('left')) ?? DEFAULT_X, 0, MAX_COORD),
    y: clamp(cssPx(st.get('top')) ?? DEFAULT_Y, 0, MAX_COORD),
    w: clamp(w ?? DEFAULT_W, MIN_BOX_W, MAX_BOX_W),
    ...(h !== undefined && h > 0 ? { h: Math.min(h, MAX_COORD) } : {}),
  };
}

/** A rough height (the editor sizes boxes to their content; this only places the loose box below the others). */
function estimateHeight(content: PMNode[], h?: number): number {
  if (h !== undefined) return h;
  return content.reduce((sum, b) => sum + (b.type === 'image' ? 240 : b.type === 'table' ? 32 * (b.content?.length ?? 1) : 28), 0);
}

/**
 * Split a page into boxes, or null when nothing at the top level is absolutely positioned.
 * Each positioned element becomes one box (empty ones are dropped); everything else goes, in order,
 * into one more box placed below the others.
 */
function canvasBoxes(c: Converter, children: HNode[]): ConvertedBox[] | null {
  const geoms = children.map(positioned);
  if (!geoms.some(Boolean)) return null;
  const boxes: (ConvertedBox & { bottom: number })[] = [];
  const loose: HNode[] = [];
  children.forEach((n, i) => {
    const g = geoms[i];
    if (!g || boxes.length >= MAX_BOXES) return void loose.push(n);
    // A positioned <div> holds the content; a positioned <img>/<object>/<p> is the content.
    const content = n.tag === 'div' ? c.blocks(n.children) : c.blocks([n]);
    if (content.every((b) => b.type === 'paragraph' && !b.content?.length)) return; // nothing in it
    boxes.push({ x: g.x, y: g.y, w: g.w, z: boxes.length, doc: { type: 'doc', content }, bottom: g.y + estimateHeight(content, g.h) });
  });
  // OneNote measures from the top-left of the whole page, title block included: its first outline sits at about
  // (48, 115). Notivelo draws its own title above the canvas, so measured the same way the layout would start a
  // title's height (and OneNote's margin) too low and too far right. The canvas starts at the layout instead: every
  // box moves up and left by the empty space above and beside the topmost and leftmost, keeping where they are
  // relative to each other.
  if (boxes.length) {
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    for (const b of boxes) {
      b.x -= minX;
      b.y -= minY;
      b.bottom -= minY;
    }
  }
  const rest = c.blocks(loose);
  if (rest.length) {
    const y = boxes.length ? Math.max(...boxes.map((b) => b.bottom)) + GAP : DEFAULT_Y;
    const x = boxes.length ? Math.min(...boxes.map((b) => b.x)) : DEFAULT_X;
    boxes.push({ x, y: clamp(y, 0, MAX_COORD), w: DEFAULT_W, z: boxes.length, doc: { type: 'doc', content: rest }, bottom: 0 });
  }
  if (!boxes.length) return null; // positioned, but nothing in it: an ordinary empty document
  return boxes.map(({ bottom: _bottom, ...b }) => b);
}

// ───────── ProseMirror JSON → Yjs (the shape y-prosemirror / @tiptap/y-tiptap uses) ─────────

/** Write a document's block content into a Y.XmlFragment: element nodeName = node type, text marks = format attributes. */
export function jsonToYFragment(doc: PMNode, frag: Y.XmlFragment) {
  const build = (nodes: PMNode[]): (Y.XmlElement | Y.XmlText)[] => {
    const out: (Y.XmlElement | Y.XmlText)[] = [];
    let text: Y.XmlText | null = null;
    let at = 0;
    for (const n of nodes) {
      if (n.type === 'text') {
        if (!n.text) continue;
        if (!text) {
          text = new Y.XmlText();
          out.push(text);
          at = 0;
        }
        const attrs: Record<string, unknown> = {};
        for (const m of n.marks ?? []) attrs[m.type] = m.attrs ?? {};
        text.insert(at, n.text, attrs);
        at += n.text.length;
        continue;
      }
      text = null;
      const el = new Y.XmlElement(n.type);
      for (const [k, v] of Object.entries(n.attrs ?? {})) if (v !== null && v !== undefined) el.setAttribute(k, v as string);
      const kids = build(n.content ?? []);
      if (kids.length) el.insert(0, kids);
      out.push(el);
    }
    return out;
  };
  const kids = build(doc.content ?? []);
  if (kids.length) frag.insert(0, kids);
}
