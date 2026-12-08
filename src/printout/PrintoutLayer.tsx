// PDF printouts on the canvas (docs/design/pdf-printout.md): each printed page as an image under
// the text boxes and ink, with a header chip over each printout linking to the original file.
// Locked (the default): the images ignore the pointer, so a click on them starts a text box and
// the pen draws on them. Unlocked: drag a page to move the whole printout; the chip can remove it.
import { Fragment, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as Y from 'yjs';
import { FileText, Lock, LockOpen, Trash2 } from 'lucide-react';
import { fileUrl } from '../api.ts';
import { toast } from '../store.ts';
import { PRINTOUTS_KEY, PRINTOUT_HEADER_H, movePrintoutSet, printoutSets, readPrintouts, removePrintoutSet, setPrintoutLocked, type PrintoutPage } from '../../shared/printout.ts';
import { GEOM_ORIGIN } from '../editor/canvasUndo.ts';
import { usePendingPrintouts } from './insert.ts';
import '../styles/printout.css';

/** Live printed pages of a page. */
export function usePrintouts(doc: Y.Doc): PrintoutPage[] {
  const map = useMemo(() => doc.getMap<unknown>(PRINTOUTS_KEY), [doc]);
  const [pages, setPages] = useState<PrintoutPage[]>(() => readPrintouts(doc));
  useEffect(() => {
    const update = () => setPages(readPrintouts(doc));
    update();
    map.observeDeep(update);
    return () => map.unobserveDeep(update);
  }, [doc, map]);
  return pages;
}

const NO_PENDING: never[] = [];

interface Props {
  doc: Y.Doc;
  pageId: string;
  pages: PrintoutPage[];
  canEdit: boolean;
  /** Phones: pages in the flow, full width, under the text boxes. */
  stacked: boolean;
  undo: Y.UndoManager;
}

export function PrintoutLayer({ doc, pageId, pages, canEdit, stacked, undo }: Props) {
  const sets = useMemo(() => printoutSets(pages), [pages]);
  const pending = usePendingPrintouts((s) => s.byPage[pageId] ?? NO_PENDING);
  const drag = useRef<{ set: string; from: Map<string, { x: number; y: number }>; px: number; py: number; frame: number; dx: number; dy: number } | null>(null);

  const step = (fn: () => void) => {
    undo.stopCapturing();
    fn();
    undo.stopCapturing();
  };
  const toggleLock = (set: string, locked: boolean) => step(() => setPrintoutLocked(doc, set, !locked, GEOM_ORIGIN));
  const remove = (set: string, name: string) => {
    step(() => removePrintoutSet(doc, set, GEOM_ORIGIN));
    const item = undo.undoStack.at(-1);
    toast(`Removed the printout of ${name}`, { action: { label: 'Undo', run: () => undo.undoStack.at(-1) === item && undo.undo() } });
  };

  const startDrag = (p: PrintoutPage, e: ReactPointerEvent<HTMLElement>) => {
    if (!canEdit || p.locked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture?.(e.pointerId);
    const from = new Map(pages.filter((q) => q.set === p.set).map((q) => [q.id, { x: q.x, y: q.y }]));
    drag.current = { set: p.set, from, px: e.clientX, py: e.clientY, frame: 0, dx: 0, dy: 0 };
    undo.stopCapturing();
    undo.captureTimeout = Number.MAX_SAFE_INTEGER; // the whole drag is one undo step
    const flush = () => {
      const d = drag.current;
      if (!d) return;
      d.frame = 0;
      movePrintoutSet(doc, d.set, d.from, d.dx, d.dy, GEOM_ORIGIN);
    };
    const move = (ev: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      d.dx = ev.clientX - d.px;
      d.dy = ev.clientY - d.py;
      if (!d.frame) d.frame = requestAnimationFrame(flush);
    };
    const up = () => {
      const d = drag.current;
      if (d?.frame) cancelAnimationFrame(d.frame);
      flush();
      drag.current = null;
      undo.captureTimeout = 500;
      undo.stopCapturing();
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      document.body.classList.remove('canvas-dragging');
    };
    document.body.classList.add('canvas-dragging');
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const chip = (set: PrintoutPage[]) => {
    const first = set[0]!;
    const href = fileUrl(first.file);
    // Re-sign when used: the page may have been open for hours.
    const resign = (e: { currentTarget: HTMLAnchorElement }) => void (e.currentTarget.href = fileUrl(first.file));
    return (
      <div
        className={`printout-chip ${first.locked ? '' : 'is-unlocked'}`}
        style={stacked ? undefined : { left: first.x, top: Math.max(0, first.y - PRINTOUT_HEADER_H) }}
        data-testid="printout-chip"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <FileText size={14} aria-hidden />
        <a href={href} onMouseDown={resign} onFocus={resign} target="_blank" rel="noopener noreferrer" title={`Open the original: ${first.name}`}>
          {first.name}
        </a>
        <span className="printout-chip-meta">
          {set.length === 1 ? 'Printout' : `Printout · ${set.length} pages`}
          {first.pages > set.length ? ` of ${first.pages}` : ''}
        </span>
        {canEdit && (
          <button type="button" className="icon-btn btn-ghost" title={first.locked ? 'Unlock to move or remove the printout' : 'Lock the printout in place'} aria-label={first.locked ? 'Unlock printout' : 'Lock printout'} aria-pressed={first.locked} onClick={() => toggleLock(first.set, first.locked)}>
            {first.locked ? <Lock size={14} /> : <LockOpen size={14} />}
          </button>
        )}
        {canEdit && !first.locked && (
          <button type="button" className="icon-btn btn-ghost" title="Remove the printout (the attached PDF stays in the page's files)" aria-label="Remove printout" onClick={() => remove(first.set, first.name)}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
    );
  };

  const image = (p: PrintoutPage) => (
    <img
      key={p.id}
      className={`printout-page ${p.locked ? 'is-locked' : 'is-unlocked'}`}
      src={fileUrl(p.src)}
      alt={`${p.name}, page ${p.page}`}
      width={p.w}
      height={p.h}
      loading="lazy"
      decoding="async"
      draggable={false}
      data-printout-id={p.id}
      style={stacked ? undefined : { left: p.x, top: p.y, width: p.w, height: p.h }}
      onPointerDown={(e) => startDrag(p, e)}
    />
  );

  return (
    <>
      {sets.map((set) =>
        stacked ? (
          <div key={set[0]!.set} className="printout-stack">
            {chip(set)}
            {set.map(image)}
          </div>
        ) : (
          <Fragment key={set[0]!.set}>
            {chip(set)}
            {set.map(image)}
          </Fragment>
        ),
      )}
      {pending.map((p) => (
        <div key={p.key} className="printout-chip is-pending" style={stacked ? undefined : { left: 0, top: p.y }} role="status">
          <FileText size={14} aria-hidden />
          <span>
            Inserting {p.name}… {p.done} of {p.total} page{p.total === 1 ? '' : 's'}
          </span>
        </div>
      ))}
    </>
  );
}

