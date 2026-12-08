// Drag a row of a short vertical list into a new place by its grip (workspaces in the notebook dropdown and in
// Settings → Workspaces). Follows docs/design/drag-drop-rules.md as far as a flat list goes:
//   - pointer (mouse, pen, touch) on the grip, 6 px slop before a drag starts; the page doesn't scroll while dragging;
//   - the pointer's height alone picks the gap: the row under it (or the nearest), top half = above, bottom half = below;
//   - one indicator (accent, 2 px, small ring at its start) shows the gap; dropping in place does nothing;
//   - one change on drop; Escape or a cancelled touch drops nothing.
// Rows are the container's `[data-reorder-id]` elements, in DOM order.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { moveToGap } from '../../store/workspaceOrder.ts';
import './listReorder.css';

const SLOP = 6;

interface Drag {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  gap: number | null;
}

export interface ListReorder {
  /** Props for a row's grip. */
  gripProps: (id: string, label: string) => Record<string, unknown>;
  /** The id being dragged (after the slop), for styling. */
  dragging: string | null;
  /** The indicator, rendered inside the (position: relative) container. */
  indicator: ReactElement | null;
}

export function useListReorder(container: RefObject<HTMLElement | null>, ids: readonly string[], onMove: (next: string[]) => void): ListReorder {
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [line, setLine] = useState<{ top: number; left: number; width: number } | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  const rows = () => [...(container.current?.querySelectorAll<HTMLElement>('[data-reorder-id]') ?? [])];

  /** The gap for the pointer's height, and where its line goes (container coordinates). */
  const gapAt = (y: number) => {
    const el = container.current;
    const rs = rows();
    if (!el || !rs.length) return null;
    const boxes = rs.map((r) => r.getBoundingClientRect());
    let i = boxes.findIndex((b) => y >= b.top && y < b.bottom);
    if (i < 0) i = y < boxes[0].top ? 0 : boxes.length - 1;
    const b = boxes[i];
    const below = y >= b.top + b.height / 2;
    const gap = below ? i + 1 : i;
    const c = el.getBoundingClientRect();
    const top = (below ? b.bottom : b.top) - c.top + el.scrollTop;
    return { gap, line: { top, left: b.left - c.left, width: b.width } };
  };

  const end = useCallback((drop: boolean) => {
    const d = drag.current;
    drag.current = null;
    setDragging(null);
    setLine(null);
    document.documentElement.classList.remove('is-list-reordering');
    if (!drop || !d?.active || d.gap === null) return;
    const next = moveToGap(idsRef.current, d.id, d.gap);
    if (next) onMoveRef.current(next);
  }, []);

  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current?.active) {
        e.preventDefault();
        e.stopPropagation();
        end(false);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [end]);

  const gripProps = (id: string, label: string) => ({
    role: 'button',
    tabIndex: 0,
    'aria-label': `Move ${label}`,
    title: 'Drag to reorder (or Alt+↑/↓)',
    className: 'list-reorder-grip',
    'data-dragging': dragging === id ? 'true' : undefined,
    onClick: (e: ReactMouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      e.stopPropagation();
      const list = idsRef.current;
      const i = list.indexOf(id);
      const next = moveToGap(list, id, e.key === 'ArrowUp' ? i - 1 : i + 2);
      if (i >= 0 && next && (e.key === 'ArrowUp' ? i > 0 : i < list.length - 1)) onMoveRef.current(next);
    },
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      drag.current = { id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, gap: null };
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const d = drag.current;
      if (!d || d.pointerId !== e.pointerId) return;
      if (!d.active) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < SLOP) return;
        d.active = true;
        setDragging(d.id);
        document.documentElement.classList.add('is-list-reordering');
      }
      e.preventDefault();
      const g = gapAt(e.clientY);
      d.gap = g?.gap ?? null;
      // Dropping in place (the gaps right above and below the row) shows no line.
      const from = idsRef.current.indexOf(d.id);
      setLine(g && g.gap !== from && g.gap !== from + 1 ? g.line : null);
    },
    onPointerUp: (e: ReactPointerEvent) => {
      if (drag.current?.pointerId !== e.pointerId) return;
      e.stopPropagation();
      end(true);
    },
    onPointerCancel: () => end(false),
    onLostPointerCapture: () => {
      if (drag.current && !drag.current.active) drag.current = null;
    },
  });

  const indicator = line ? (
    <div className="list-reorder-indicator" aria-hidden="true" style={{ top: line.top, left: line.left, width: line.width }} />
  ) : null;

  return { gripProps, dragging, indicator };
}
