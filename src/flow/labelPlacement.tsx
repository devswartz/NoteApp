// Collision-aware placement of edge labels. After every move/zoom (throttled) the canvas tries
// points along each visible edge's path (t = 0.5, 0.4, 0.6, 0.3, ...) and takes the first where the label box clears
// every card (6px padding) and every label placed before it. Labels are placed in a stable order (the selected
// edge first, then by id). With no free spot the edge gets a small dot instead; hovering it shows the label in a
// tooltip above everything. With "Show all connections" on, every label stays a label (the least crowded spot).
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';

export type LabelSpot = { x: number; y: number; dot?: boolean };
export const useLabelSpots = create<{ spots: Record<string, LabelSpot> }>(() => ({ spots: {} }));
export const LABEL_MAX = 24;
export const truncateLabel = (s: string) => (s.length > LABEL_MAX ? `${s.slice(0, LABEL_MAX - 1)}…` : s);

export interface LabelReq {
  id: string;
  /** Characters shown (already truncated), or 0 for a count chip. */
  chars: number;
  first?: boolean;
  /** Always a label, never a dot ("Show all connections"): with no free spot it takes the least crowded one. */
  force?: boolean;
}
type Rect = { x0: number; y0: number; x1: number; y1: number };
const T = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.15, 0.85, 0.1, 0.9];
const hit = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/**
 * `paths`: the SVG path of each edge by id; `cards`: card bounds in flow units. Labels are drawn inside the zoomed
 * viewport (EdgeLabelRenderer), so they scale with the cards: their boxes are in flow units and do not depend on the
 * zoom. (Dividing by the zoom, as this once did, made every box twice too big at the usual fit zoom of about 0.5, so
 * nearly every label became a dot a moment after "Show all connections" drew it.)
 */
export function planLabels(reqs: LabelReq[], paths: Map<string, SVGGeometryElement>, cards: Rect[]): Record<string, LabelSpot> {
  const pad = 6;
  const padded = cards.map((r) => ({ x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad, y1: r.y1 + pad }));
  const placed: Rect[] = [];
  const out: Record<string, LabelSpot> = {};
  const ordered = [...reqs].sort((a, b) => Number(!!b.first) - Number(!!a.first) || (a.id < b.id ? -1 : 1));
  for (const r of ordered) {
    const path = paths.get(r.id);
    if (!path) continue;
    const len = path.getTotalLength();
    const w = r.chars ? r.chars * 6.6 + 30 : 30;
    const h = r.chars ? 24 : 22;
    let free: LabelSpot | null = null;
    let clear: LabelSpot | null = null; // not on a card (for the dot)
    let least: { spot: LabelSpot; box: Rect; cost: number } | null = null; // for `force`: fewest cards, then labels, covered
    for (const t of T) {
      const p = path.getPointAtLength(len * t);
      const box = { x0: p.x - w / 2 - pad, y0: p.y - h / 2 - pad, x1: p.x + w / 2 + pad, y1: p.y + h / 2 + pad };
      if (r.force) {
        const cost = cards.filter((c) => hit(box, c)).length * 10 + placed.filter((c) => hit(box, c)).length;
        if (!least || cost < least.cost) least = { spot: { x: p.x, y: p.y }, box, cost };
      }
      if (padded.some((c) => hit(box, c))) {
        const dotBox = { x0: p.x - 6, y0: p.y - 6, x1: p.x + 6, y1: p.y + 6 };
        if (!clear && !cards.some((c) => hit(dotBox, c))) clear = { x: p.x, y: p.y, dot: true };
        continue;
      }
      if (placed.some((c) => hit(box, c))) continue;
      free = { x: p.x, y: p.y };
      placed.push(box);
      break;
    }
    if (free) out[r.id] = free;
    else if (least) {
      out[r.id] = least.spot;
      placed.push(least.box);
    } else {
      const mid = path.getPointAtLength(len / 2);
      out[r.id] = clear ?? { x: mid.x, y: mid.y, dot: true };
    }
  }
  return out;
}

export function setSpots(next: Record<string, LabelSpot>) {
  const cur = useLabelSpots.getState().spots;
  const a = Object.keys(next);
  if (a.length === Object.keys(cur).length && a.every((k) => cur[k] && cur[k]!.x === next[k]!.x && cur[k]!.y === next[k]!.y && !!cur[k]!.dot === !!next[k]!.dot)) return;
  useLabelSpots.setState({ spots: next });
}

/** The small dot an edge shows when its label has no free place; hover shows the text above everything. */
export function LabelDot({ x, y, text, color, onClick }: { x: number; y: number; text: string; color?: string; onClick?: () => void }) {
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        className="flow-label-dot nodrag nopan"
        style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`, ...(color ? { ['--edge-color' as string]: color } : {}) }}
        aria-label={text}
        data-testid="flow-label-dot"
        onClick={onClick}
        onMouseEnter={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setTip({ x: b.left + b.width / 2, y: b.top });
        }}
        onMouseLeave={() => setTip(null)}
      />
      {tip &&
        createPortal(
          <div className="flow-label-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}
