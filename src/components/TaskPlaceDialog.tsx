// "Move to page…" and "Make subtask of…" (docs/design/task-model.md §4, tasks-page.md §2 Place group): pick a page (in
// any workspace you can edit) or a parent task, and the tasks move there in one request (src/store/taskPlacement.ts).
// Opened from the Tasks page's ribbon, bar and keys (M), the note's bulk bar, and the task's details sheet ("Place on
// page…" for a task without a line). Mounted once in the app shell: openPlaceDialog() from anywhere.
import { useMemo, useState } from 'react';
import { create } from 'zustand';
import { CircleCheck, FileText, Search } from 'lucide-react';
import { useStore } from '../store.ts';
import { useTasks } from '../store/tasks.ts';
import { useUnified } from '../store/unified.ts';
import { makeSubtasks, moveTasks } from '../store/taskPlacement.ts';
import { Dialog, Input } from './ui.tsx';
import type { PageMeta, Section } from '../../shared/types.ts';

type Mode = 'page' | 'parent';
const usePlace = create<{ ids: string[]; mode: Mode; title?: string } | { ids: null }>(() => ({ ids: null }));

/** Open the picker for these tasks. */
export function openPlaceDialog(ids: string[], mode: Mode, title?: string) {
  if (ids.length) usePlace.setState({ ids, mode, title });
}
const close = () => usePlace.setState({ ids: null });

interface PageOption {
  page: PageMeta;
  where: string;
}

/** Every page you can see, with "Workspace · Notebook › Section" (the cross-workspace tree when the server has one). */
function usePageOptions(): PageOption[] {
  const own = useStore((s) => s.tree);
  const ws = useStore((s) => s.workspaces);
  const wsId = useStore((s) => s.wsId);
  const unified = useUnified((s) => s.tree);
  return useMemo(() => {
    const sections = new Map<string, Section>();
    const notebooks = new Map<string, { name: string; ws: string }>();
    if (unified) {
      for (const w of unified.workspaces) for (const nb of w.notebooks) notebooks.set(nb.id, { name: nb.name, ws: w.name });
      for (const s of unified.sections) sections.set(s.id, s);
    }
    const wsName = ws.find((w) => w.id === wsId)?.name ?? '';
    for (const nb of own.notebooks) if (!notebooks.has(nb.id)) notebooks.set(nb.id, { name: nb.name, ws: wsName });
    for (const s of own.sections) if (!sections.has(s.id)) sections.set(s.id, s);
    const pages = new Map<string, PageMeta>();
    for (const p of [...(unified?.pages ?? []), ...own.pages]) if (!pages.has(p.id)) pages.set(p.id, p);
    const many = (unified?.workspaces.length ?? 1) > 1;
    return [...pages.values()]
      .filter((p) => !p.locked)
      .map((page) => {
        const s = sections.get(page.sectionId);
        const nb = s ? notebooks.get(s.notebookId) : undefined;
        const where = [many ? nb?.ws : '', nb?.name, s?.name].filter(Boolean).join(' › ');
        return { page, where };
      })
      .sort((a, b) => a.where.localeCompare(b.where) || a.page.position - b.page.position);
  }, [own, ws, wsId, unified]);
}

export function TaskPlaceDialogHost() {
  const st = usePlace();
  if (!st.ids) return null;
  return <PlaceDialog key={st.ids.join(',') + st.mode} ids={st.ids} mode={st.mode} title={st.title} />;
}

function PlaceDialog({ ids, mode, title }: { ids: string[]; mode: Mode; title?: string }) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const pages = usePageOptions();
  const tasks = useTasks();
  const n = ids.length;
  const what = n === 1 ? 'task' : `${n} tasks`;
  const choosePage = (pageId: string) => {
    close();
    void moveTasks(ids, { pageId });
  };
  const chooseParent = (parentId: string) => {
    close();
    void makeSubtasks(ids, parentId);
  };
  const listed = new Set(ids);
  const parents =
    mode === 'parent'
      ? Object.values(tasks)
          .filter((t) => !t.parentId && t.status === 'open' && !listed.has(t.id) && (!needle || t.title.toLowerCase().includes(needle)))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 60)
      : [];
  const shown = mode === 'page' ? pages.filter((o) => !needle || o.page.title.toLowerCase().includes(needle) || o.where.toLowerCase().includes(needle)).slice(0, 80) : [];
  return (
    <Dialog open onClose={close} title={title ?? (mode === 'page' ? `Move ${what} to page…` : `Make ${what} a subtask of…`)} size="sm">
      <Input
        icon={<Search size={15} />}
        placeholder={mode === 'page' ? 'Find a page…' : 'Find a task…'}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
        aria-label={mode === 'page' ? 'Find a page' : 'Find a task'}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          if (mode === 'page' && shown[0]) choosePage(shown[0].page.id);
          if (mode === 'parent' && parents[0]) chooseParent(parents[0].id);
        }}
      />
      <div className="move-list task-place-list" role="listbox" aria-label={mode === 'page' ? 'Pages' : 'Tasks'}>
        {mode === 'page' &&
          shown.map((o) => (
            <button key={o.page.id} type="button" role="option" aria-selected={false} className="move-option" onClick={() => choosePage(o.page.id)}>
              <FileText size={14} />
              <span className="grow truncate">
                {o.page.title || 'Untitled'}
                {o.where && <span className="muted small task-place-where"> · {o.where}</span>}
              </span>
            </button>
          ))}
        {mode === 'parent' &&
          parents.map((t) => (
            <button key={t.id} type="button" role="option" aria-selected={false} className="move-option" onClick={() => chooseParent(t.id)}>
              <CircleCheck size={14} />
              <span className="grow truncate">{t.title || 'Untitled task'}</span>
            </button>
          ))}
        {((mode === 'page' && !shown.length) || (mode === 'parent' && !parents.length)) && <p className="muted small">Nothing matches.</p>}
      </div>
    </Dialog>
  );
}
