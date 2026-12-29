// The tiny, safe Markdown of the legal pages (legal/*.md): headings (#, ##, ###), paragraphs, bullet and
// numbered lists, links, **bold**, *italic* and `code`. Anything else, including raw HTML, is plain text.
// HTML comments (<!-- ... -->) are dropped first, so the owner can leave notes in the files.
//
// One parser, two outputs: the web app draws React elements from it (src/lib/markdown.tsx), and the server
// writes the same elements as HTML into the page it sends for /privacy, /terms and /support
// (server/legalPages.ts), so the text is readable without JavaScript. tests/legal.test.ts holds the two equal.

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] };

/** A piece of a line: plain text, or a marked-up span. */
export type Inline =
  | string
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] };

/** Fills {{NAME}} placeholders; unknown names are left as they are. */
export function fillPlaceholders(md: string, values: Record<string, string>): string {
  return md.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => values[k] ?? m);
}

export function stripComments(md: string): string {
  return md.replace(/<!--[\s\S]*?-->/g, '');
}

export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = () => {
    if (para.length) blocks.push({ type: 'paragraph', text: para.join(' ') });
    if (list) blocks.push({ type: 'list', ...list });
    para = [];
    list = null;
  };
  for (const raw of stripComments(md).replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ type: 'heading', level: h[1].length as 1 | 2 | 3, text: h[2].trim() });
      continue;
    }
    const li = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      const ordered = !li[1];
      if (para.length || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push(li[3].trim());
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list.items[list.items.length - 1] += ' ' + line.trim(); // wrapped list item
      continue;
    }
    if (list) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** Only web links, email links and in-app paths are allowed as link targets. */
export function safeHref(href: string): string | null {
  const h = href.trim();
  if (/^(https?:\/\/|mailto:[^\s@]+@)/i.test(h)) return h;
  if (/^\/(?!\/)/.test(h)) return h;
  return null;
}

const INLINE = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|([^\s@<>()]+@[^\s@<>()]+\.[A-Za-z]{2,})/g;

/**
 * Splits a line into text and spans. A link with a target that isn't allowed stays plain text; a bare email address
 * becomes a mailto link. Inside a link's own text nothing becomes a link again (`inLink`): a link in a link is not
 * valid HTML, and a browser reading it from the server's page would split it in two.
 */
export function parseInline(text: string, inLink = false): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push({ type: 'code', text: m[1] });
    else if (m[2] !== undefined) {
      const href = inLink ? null : safeHref(m[3]);
      out.push(href ? { type: 'link', href, children: parseInline(m[2], true) } : m[2]);
    } else if (m[4] !== undefined) out.push({ type: 'strong', children: parseInline(m[4], inLink) });
    else if (m[5] !== undefined) out.push({ type: 'em', children: parseInline(m[5], inLink) });
    else out.push(inLink ? m[6] : { type: 'link', href: `mailto:${m[6]}`, children: [m[6]] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Text or an attribute value as HTML: the same five characters React escapes. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#x27;'));
}

function inlineHtml(parts: Inline[]): string {
  return parts
    .map((p) => {
      if (typeof p === 'string') return escapeHtml(p);
      if (p.type === 'code') return `<code>${escapeHtml(p.text)}</code>`;
      if (p.type === 'link') return `<a href="${escapeHtml(p.href)}">${inlineHtml(p.children)}</a>`;
      return `<${p.type}>${inlineHtml(p.children)}</${p.type}>`;
    })
    .join('');
}

/** The Markdown as HTML, placeholders filled. Every piece of text and every link target is escaped; no HTML from the source passes through. */
export function markdownHtml(source: string, values: Record<string, string> = {}): string {
  return parseBlocks(fillPlaceholders(source, values))
    .map((b) => {
      if (b.type === 'heading') return `<h${b.level}>${inlineHtml(parseInline(b.text))}</h${b.level}>`;
      if (b.type === 'paragraph') return `<p>${inlineHtml(parseInline(b.text))}</p>`;
      const tag = b.ordered ? 'ol' : 'ul';
      return `<${tag}>${b.items.map((it) => `<li>${inlineHtml(parseInline(it))}</li>`).join('')}</${tag}>`;
    })
    .join('');
}

/** The public legal pages: address → file in legal/ and page title. */
export const LEGAL_DOCS = {
  privacy: { file: 'privacy.md', title: 'Privacy Policy' },
  terms: { file: 'terms.md', title: 'Terms of Service' },
  support: { file: 'support.md', title: 'Support' },
} as const;
export type LegalDoc = keyof typeof LEGAL_DOCS;

/** The values for the {{…}} placeholders when the server sets no other (LEGAL_CONTACT_EMAIL, LEGAL_OPERATOR_NAME). */
export const LEGAL_DEFAULT_CONTACT_EMAIL = 'support@notiveloapp.com';
export const LEGAL_DEFAULT_OPERATOR_NAME = 'Notivelo';
