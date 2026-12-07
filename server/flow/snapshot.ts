// A PNG picture of a Flow graph as laid out (the flow_snapshot tool, docs/flow/DESIGN.md §Snapshot), so an agent can
// look at what it arranged. Rendered without a browser: an SVG built from the same geometry the canvas and the quality
// report use (saved positions and card sizes, shared/flowEdgeRoute.ts for the lines), turned into a PNG by resvg-js
// with a bundled font (DejaVu Sans; the server image has no system fonts). Not pixel-identical to the web app:
// faithful in positions, sizes and edge routes.
import { createRequire } from 'node:module';
import { Resvg } from '@resvg/resvg-js';
import type { FlowEdge, FlowGraphFull, FlowNode } from '../../shared/flow.ts';
import { EDGE_COLOR, NODE_COLOR, edgeTypeName, nodeTypeName } from '../../shared/flowMeta.ts';
import { SNAPSHOT_DEFAULT_PX, SNAPSHOT_MAX_PX, edgeLines, layoutQuality, type QualityReport } from '../../shared/flowQuality.ts';
import type { Positions, Sizes } from '../../shared/flowLayout.ts';

const require = createRequire(import.meta.url);
const FONTS = [require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'), require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf')];

const MARGIN = 40;
const HEADER = 36;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
// DejaVu Sans is a little wider than the app's system font: about 0.6 em per glyph (bold 0.66).
const fit = (text: string, px: number, size: number, bold = false): string[] => {
  const per = Math.max(4, Math.floor(px / (size * (bold ? 0.66 : 0.6))));
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= per) cur = next;
    else {
      if (cur) lines.push(cur);
      cur = w.length > per ? `${w.slice(0, per - 1)}…` : w;
    }
    if (lines.length === 2) break;
  }
  if (lines.length < 2 && cur) lines.push(cur);
  if (lines.length === 2 && words.join(' ').length > lines.join(' ').length && !lines[1]!.endsWith('…')) lines[1] = `${lines[1]!.slice(0, Math.max(1, per - 1))}…`;
  return lines.slice(0, 2);
};

const STATUS_COLOR: Record<FlowNode['status'], string> = { planned: '#a1a1aa', in_development: '#d97706', implemented: '#16a34a', deprecated: '#dc2626' };

function card(n: FlowNode, x: number, y: number, w: number, h: number): string {
  const color = NODE_COLOR[n.type];
  const textX = x + 48;
  const avail = w - 48 - 24;
  const title = fit(n.name, avail, 14, true);
  const sub = n.description ? fit(n.description, avail, 12) : [nodeTypeName(n.type, n.customType)];
  const lines = title.length + sub.length;
  let ty = y + h / 2 - (lines * 16) / 2 + 12;
  const out = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="#d4d4d8" stroke-width="1"${n.status === 'planned' ? ' stroke-dasharray="5 4"' : ''}/>`,
    `<rect x="${x + 12}" y="${y + h / 2 - 14}" width="28" height="28" rx="7" fill="${color}" fill-opacity="0.16"/>`,
    `<rect x="${x + 20}" y="${y + h / 2 - 6}" width="12" height="12" rx="3" fill="${color}"/>`,
    `<circle cx="${x + w - 14}" cy="${y + 14}" r="4" fill="${STATUS_COLOR[n.status]}"/>`,
  ];
  for (const t of title) {
    out.push(`<text x="${textX}" y="${ty}" font-family="DejaVu Sans" font-weight="bold" font-size="14" fill="#18181b">${esc(t)}</text>`);
    ty += 17;
  }
  for (const t of sub) {
    out.push(`<text x="${textX}" y="${ty}" font-family="DejaVu Sans" font-size="12" fill="#71717a">${esc(t)}</text>`);
    ty += 15;
  }
  return out.join('');
}

/** The SVG of the graph (exported for tests). */
export function snapshotSvg(full: FlowGraphFull, positions: Positions, sizes: Sizes, opts: { labels?: boolean } = {}): { svg: string; width: number; height: number; quality: QualityReport } {
  const rects = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const n of full.nodes) {
    const p = positions[n.id];
    if (p) rects.set(n.id, { x: p.x, y: p.y, w: sizes[n.id]!.w, h: sizes[n.id]!.h });
  }
  const geo = edgeLines(rects, full.edges);
  const quality = layoutQuality(rects, full.edges, geo);
  const b = quality.bounds;
  const x0 = b.x - MARGIN;
  const y0 = b.y - MARGIN - HEADER;
  const width = Math.max(320, b.w + 2 * MARGIN);
  const height = Math.max(160, b.h + 2 * MARGIN + HEADER);
  const byId = new Map(full.edges.map((e) => [e.id, e]));
  const colors = [...new Set(full.edges.map((e) => EDGE_COLOR[e.type]))];
  const marker = (c: string) => `m${colors.indexOf(c)}`;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x0} ${y0} ${width} ${height}">`,
    '<defs>',
    ...colors.map((c) => `<marker id="${marker(c)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`),
    '</defs>',
    `<rect x="${x0}" y="${y0}" width="${width}" height="${height}" fill="#fafafa"/>`,
    `<text x="${x0 + MARGIN}" y="${y0 + 30}" font-family="DejaVu Sans" font-weight="bold" font-size="16" fill="#3f3f46">${esc(full.graph.name)}</text>`,
  ];
  const lineOf = (e: FlowEdge, d: string) =>
    `<path d="${d}" fill="none" stroke="${EDGE_COLOR[e.type]}" stroke-width="1.6"${e.status === 'planned' ? ' stroke-dasharray="6 4"' : ''}${e.status === 'deprecated' ? ' stroke-opacity="0.45"' : ''} marker-end="url(#${marker(EDGE_COLOR[e.type])})"/>`;
  for (const l of geo.lines) parts.push(lineOf(byId.get(l.id)!, l.path));
  // Self-loops: over the top of the card, as the canvas draws them.
  for (const e of full.edges) {
    const r = e.sourceId === e.targetId ? rects.get(e.sourceId) : undefined;
    if (!r) continue;
    const sx = r.x + r.w;
    const tx = r.x;
    const y = r.y + r.h / 2;
    parts.push(lineOf(e, `M ${sx} ${y} C ${sx + 70} ${y - 110}, ${tx - 70} ${y - 110}, ${tx} ${y}`));
  }
  for (const n of full.nodes) {
    const r = rects.get(n.id);
    if (r) parts.push(card(n, r.x, r.y, r.w, r.h));
  }
  if (opts.labels) {
    for (const l of geo.lines) {
      const e = byId.get(l.id)!;
      let text = e.label || edgeTypeName(e.type, e.customType);
      if (text.length > 24) text = `${text.slice(0, 23)}…`;
      const w = text.length * 6.4 + 10;
      parts.push(
        `<rect x="${l.label.x - w / 2}" y="${l.label.y - 9}" width="${w}" height="18" rx="5" fill="#ffffff" stroke="${EDGE_COLOR[e.type]}" stroke-width="0.8"/>`,
        `<text x="${l.label.x}" y="${l.label.y + 4}" text-anchor="middle" font-family="DejaVu Sans" font-size="11" fill="#3f3f46">${esc(text)}</text>`,
      );
    }
  }
  parts.push('</svg>');
  return { svg: parts.join(''), width, height, quality };
}

/** The PNG: the longest side at most `maxPx` (and never enlarged more than 2x). */
export function snapshotPng(full: FlowGraphFull, positions: Positions, sizes: Sizes, opts: { labels?: boolean; maxPx?: number } = {}) {
  const { svg, width, height, quality } = snapshotSvg(full, positions, sizes, opts);
  const max = Math.min(SNAPSHOT_MAX_PX, Math.max(200, opts.maxPx ?? SNAPSHOT_DEFAULT_PX));
  const scale = Math.min(2, max / Math.max(width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: outW },
    font: { loadSystemFonts: false, fontFiles: FONTS, defaultFontFamily: 'DejaVu Sans' },
  })
    .render()
    .asPng();
  return { png, width: outW, height: Math.round(height * scale), scale, quality };
}
