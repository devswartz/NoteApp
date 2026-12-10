import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CircleCheck, Plus, Search } from 'lucide-react';
import { PageKindIcon } from './PageKindIcon.tsx';
import { formatKeys, isEnabled, useCommandList } from '../hooks/useShortcuts.ts';
import { ui, useStore, toggleTask, useTasks, useUnified, loadUnifiedTree } from '../store.ts';
import { get, unifiedApi } from '../api.ts';
import { platform } from '../platform/index.ts';
import { WorkspaceChips } from '../pages/tasks/WorkspaceChips.tsx';
import { ENTER, Kbd, MOD, Modal, keyLabel } from './ui.tsx';
import type { SearchResult, Task } from '../../shared/types.ts';
import { describeDue } from '../lib/format.ts';
import { sectionPathLabel } from '../../shared/sections.ts';
import { WorkspaceIcon } from './WorkspaceIcon.tsx';

interface Item {
  key: string;
  icon: React.ReactNode;
  label: React.ReactNode;
  sub?: React.ReactNode;
  run: () => void;
  alt?: () => void;
  match?: string;
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  if (!open) return null;
  return <PaletteInner />;
}

function highlightSnippet(s: string) {
  return s.split(/(«[^»]*»)/).map((part, i) => (part.startsWith('«') ? <mark key={i}>{part.slice(1, -1)}</mark> : part));
}

/** Search's own workspace filter (unified workspaces), remembered per device; [] = every workspace. */
const SEARCH_WS_KEY = 'noteapp.searchWsFilter';
function readSearchFilter(): string[] {
  try {
    const v = JSON.parse(platform.kv.get(SEARCH_WS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function PaletteInner() {
  const wsId = useStore((s) => s.wsId);
  const localTree = useStore((s) => s.tree);
  const allTasks = useTasks();
  // Unified workspaces: search spans every workspace (narrowed by the chips); pages open in their own workspace.
  const unified = useUnified((s) => s.unified === true);
  const utree = useUnified((s) => s.tree);
  const treeLoaded = useUnified((s) => s.treeLoaded);
  const myWs = useStore((s) => s.workspaces);
  const [wsFilter, setWsFilterState] = useState<string[]>(() => readSearchFilter().filter((id) => myWs.some((w) => w.id === id)));
  const setWsFilter = (ids: string[]) => {
    platform.kv.set(SEARCH_WS_KEY, JSON.stringify(ids));
    setWsFilterState(ids);
  };
  useEffect(() => {
    if (unified && !treeLoaded) void loadUnifiedTree().catch(() => {});
  }, [unified, treeLoaded]);
  const across = unified && !!utree;
  // One tree-like view of what search can see: every workspace's notebooks (or only this workspace's on older servers).
  const { tree, pageWs } = useMemo(() => {
    if (!across || !utree) return { tree: localTree, pageWs: (_: string) => wsId ?? '' };
    const nbWs = new Map<string, string>();
    const notebooks = utree.workspaces.flatMap((w) => w.notebooks.map((n) => (nbWs.set(n.id, w.id), n)));
    const secWs = new Map(utree.sections.map((s) => [s.id, nbWs.get(s.notebookId) ?? '']));
    const pWs = new Map(utree.pages.map((p) => [p.id, secWs.get(p.sectionId) ?? '']));
    const shown = (id: string) => !wsFilter.length || wsFilter.includes(pWs.get(id) ?? '');
    return {
      tree: { ...localTree, notebooks, sections: utree.sections, pages: utree.pages.filter((p) => shown(p.id)) },
      pageWs: (id: string) => pWs.get(id) ?? wsId ?? '',
    };
  }, [across, utree, localTree, wsFilter, wsId]);
  const wsNames = useMemo(() => new Map(myWs.map((w) => [w.id, w.name])), [myWs]);
  const wsById = useMemo(() => new Map(myWs.map((w) => [w.id, w])), [myWs]);
  const nameWs = across && myWs.length > 1 && wsFilter.length !== 1;
  const tasks = useMemo(
    () => (across && wsFilter.length ? Object.fromEntries(Object.entries(allTasks).filter(([, t]) => wsFilter.includes(t.workspaceId))) : allTasks),
    [across, wsFilter, allTasks],
  );
  const commands = useCommandList();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [index, setIndex] = useState(0);
  const [remote, setRemote] = useState<SearchResult | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!q.trim()) return setRemote(null);
    const t = setTimeout(() => {
      (unified ? unifiedApi.search(q, { workspaceIds: wsFilter.length ? wsFilter : null }) : get<SearchResult>(`/workspaces/${wsId}/search?q=${encodeURIComponent(q)}`))
        .then(setRemote)
        .catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [q, wsId, unified, wsFilter]);

  const go = (path: string) => () => {
    ui.closePalette();
    navigate(path);
  };

  const items: { title: string; items: Item[] }[] = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const crumb = (sectionId: string) => {
      const s = tree.sections.find((x) => x.id === sectionId);
      const n = tree.notebooks.find((x) => x.id === s?.notebookId);
      return sectionPathLabel(tree, sectionId, n?.name ?? '');
    };
    const pageItem = (p: { id: string; title: string; workspaceId?: string }, sub: React.ReactNode): Item => {
      const ws = p.workspaceId ?? pageWs(p.id);
      return {
        key: `p${p.id}`,
        icon: <PageKindIcon kind={tree.pages.find((x) => x.id === p.id)?.kind} size={16} />,
        label: p.title || 'Untitled',
        sub: nameWs && wsNames.get(ws) ? (
          <>
            <span className="palette-ws">
              <WorkspaceIcon ws={wsById.get(ws)} size={13} /> {wsNames.get(ws)}
            </span>{' '}
            · {sub}
          </>
        ) : (
          sub
        ),
        run: go(`/w/${ws}/p/${p.id}`),
      };
    };
    const taskItem = (t: Task): Item => ({
      key: `t${t.id}`,
      icon: <CircleCheck size={16} className={t.status === 'done' ? 'success' : ''} />,
      label: <span className={t.status === 'done' ? 'strike' : ''}>{t.title || 'Untitled task'}</span>,
      sub: t.dueDate ? describeDue(t.dueDate) : undefined,
      run: () => {
        ui.closePalette();
        ui.openTask(t.id);
      },
      alt: () => toggleTask(t.id),
    });

    const actions: Item[] = commands
      .filter((c) => c.run && (c.palette ?? true) && isEnabled(c))
      .map((c) => ({
        key: `c-${c.id}`,
        icon: c.icon,
        label: c.title,
        sub: c.keys ? <KeyHint keys={Array.isArray(c.keys) ? c.keys[0] : c.keys} /> : c.group,
        match: `${c.title} ${c.group ?? ''} ${c.keywords ?? ''}`.toLowerCase(),
        run: () => {
          ui.closePalette();
          // Let the palette close (and focus return) before the command runs.
          setTimeout(() => void c.run!(), 0);
        },
      }));

    if (!needle) {
      const recent = [...tree.pages].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6);
      return [
        { title: 'Recent pages', items: recent.map((p) => pageItem(p, crumb(p.sectionId))) },
        { title: 'Actions', items: actions },
      ];
    }

    const titleHits = tree.pages.filter((p) => (p.title || 'untitled').toLowerCase().includes(needle)).slice(0, 8);
    const seen = new Set(titleHits.map((p) => p.id));
    const contentHits = (remote?.pages ?? []).filter((p) => !seen.has(p.id));
    const localTasks = Object.values(tasks).filter((t) => t.title.toLowerCase().includes(needle));
    const taskMap = new Map<string, Task>();
    for (const t of [...localTasks, ...(remote?.tasks ?? [])]) taskMap.set(t.id, tasks[t.id] ?? t);
    const taskHits = [...taskMap.values()].sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1)).slice(0, 8);

    return [
      { title: 'Pages', items: [...titleHits.map((p) => pageItem(p, crumb(p.sectionId))), ...contentHits.map((p) => pageItem(p, <span className="snippet">{p.path ? `${p.path} · ` : ''}{highlightSnippet(p.snippet)}</span>))] },
      { title: 'Tasks', items: taskHits.map(taskItem) },
      { title: 'Actions', items: actions.filter((a) => needle.split(/\s+/).every((w) => a.match!.includes(w))) },
      {
        title: '',
        items: [
          {
            key: 'create-task',
            icon: <Plus size={16} />,
            label: (
              <>
                Create task “<b>{q}</b>”
              </>
            ),
            run: () => {
              ui.closePalette();
              ui.openQuickAdd({ text: q });
            },
          },
        ],
      },
    ].filter((g) => g.items.length);
  }, [q, tree, tasks, remote, wsId, commands, pageWs, nameWs, wsNames, wsById]); // eslint-disable-line react-hooks/exhaustive-deps

  const flat = items.flatMap((g) => g.items);
  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  return (
    <Modal open onClose={ui.closePalette} className="palette" label="Search">
      <div className="palette-input">
        <Search size={18} className="muted" />
        <input
          autoFocus
          placeholder="Search pages and tasks, or type a command…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex((i) => Math.min(flat.length - 1, i + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const it = flat[index];
              if (!it) return;
              if ((e.metaKey || e.ctrlKey) && it.alt) it.alt();
              else it.run();
            }
          }}
        />
      </div>
      {across && <WorkspaceChips value={wsFilter} onChange={setWsFilter} label="Search in" className="palette-ws-chips" />}
      <div className="palette-list" ref={listRef}>
        {items.map((g) => (
          <div key={g.title || 'x'}>
            {g.title && <div className="palette-group">{g.title}</div>}
            {g.items.map((it) => {
              const i = flat.indexOf(it);
              return (
                <button key={it.key} className={`palette-item ${i === index ? 'is-active' : ''}`} onMouseMove={() => setIndex(i)} onClick={it.run}>
                  <span className="palette-icon">{it.icon}</span>
                  <span className="palette-label truncate">{it.label}</span>
                  {it.sub && <span className="palette-sub truncate">{it.sub}</span>}
                </button>
              );
            })}
          </div>
        ))}
        {q && !flat.length && <div className="empty">No results</div>}
      </div>
      <div className="palette-foot muted small">
        ↑↓ navigate · ↵ open · {keyLabel(MOD, ENTER)} complete task · esc close
      </div>
    </Modal>
  );
}

function KeyHint({ keys }: { keys: string }) {
  return (
    <span className="key-hint">
      {formatKeys(keys).map((k, i) => (k === 'then' ? null : <Kbd key={i}>{k}</Kbd>))}
    </span>
  );
}
