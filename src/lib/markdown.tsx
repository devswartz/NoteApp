// A tiny, safe Markdown renderer for the legal pages (legal/*.md). Supports
// headings (#, ##, ###), paragraphs, bullet and numbered lists, links,
// **bold**, *italic* and `code`. Anything else, including raw HTML, is shown as
// plain text: React escapes it, and there is no dangerouslySetInnerHTML.
// HTML comments (<!-- ... -->) are dropped first, so the owner can leave notes in the files.
// The parser is shared/legalMarkdown.ts: the server writes the same text as HTML (server/legalPages.ts).
import type { ReactNode } from 'react';
import { fillPlaceholders, parseBlocks, parseInline, type Inline } from '../../shared/legalMarkdown.ts';

export { fillPlaceholders, parseBlocks, safeHref, stripComments, type Block } from '../../shared/legalMarkdown.ts';

type LinkFn = (href: string, children: ReactNode, key: number) => ReactNode;

function inlineNodes(parts: Inline[], link: LinkFn): ReactNode[] {
  const out: ReactNode[] = [];
  let k = 0;
  for (const p of parts) {
    if (typeof p === 'string') {
      // Text between spans. A link whose target isn't allowed is text too, and keeps a key as before.
      out.push(p);
      continue;
    }
    const key = k++;
    if (p.type === 'code') out.push(<code key={key}>{p.text}</code>);
    else if (p.type === 'link') out.push(link(p.href, inlineNodes(p.children, link), key));
    else if (p.type === 'strong') out.push(<strong key={key}>{inlineNodes(p.children, link)}</strong>);
    else out.push(<em key={key}>{inlineNodes(p.children, link)}</em>);
  }
  return out;
}

export function renderInline(text: string, link: LinkFn): ReactNode[] {
  return inlineNodes(parseInline(text), link);
}

const plainLink: LinkFn = (href, children, key) => (
  <a key={key} href={href}>
    {children}
  </a>
);

export function Markdown({ source, values = {}, link = plainLink }: { source: string; values?: Record<string, string>; link?: LinkFn }) {
  const blocks = parseBlocks(fillPlaceholders(source, values));
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === 'heading') {
          const H = `h${b.level}` as 'h1' | 'h2' | 'h3';
          return <H key={i}>{renderInline(b.text, link)}</H>;
        }
        if (b.type === 'paragraph') return <p key={i}>{renderInline(b.text, link)}</p>;
        const L = b.ordered ? 'ol' : 'ul';
        return (
          <L key={i}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it, link)}</li>
            ))}
          </L>
        );
      })}
    </>
  );
}
