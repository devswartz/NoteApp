// The task filter bar: an "Add filter" button and one chip per condition.
// Chips combine with AND. A chip holds several values (a task matches any of them) and can be flipped
// to "is not" (it matches none of them): "Assignee is Alice, Bob" or "Assignee is not Mike".
import { useState, type ReactNode } from 'react';
import { Check, ChevronLeft, Minus, Plus, Search, X } from 'lucide-react';
import { useStore, useTasks } from '../../store.ts';
import { Avatar, Dropdown, MenuItem, MenuLabel, MenuSeparator } from '../../components/ui.tsx';
import { groupAssignees, tickState, toggleGroup } from '../../lib/assigneeGroups.ts';
import { DEFAULT_FILTERS, NO_PICK, PICK_KEYS, activeFilterKeys, orderedTeams, teamLabel, type Filters, type PickKey } from '../../lib/taskViews.ts';
import { LabelDot } from '../../components/Labels.tsx';
import { sectionPathLabel, sectionsInOrder } from '../../../shared/sections.ts';
import type { Notebook, Team } from '../../../shared/types.ts';
import { useUnified } from '../../store/unified.ts';
import { useScopeFacets } from './scopeFacets.ts';
import { nameKey, toggleNamed } from './scope.ts';
import { useMyWorkspaces } from './WorkspaceChips.tsx';

export type Kind = 'status' | 'teamId' | 'assignee' | 'assignedBy' | 'tagsAny' | 'tagsNone' | 'due' | 'priority' | 'source' | 'notebookId' | 'sectionId' | 'pageId';
export const KINDS: { key: Kind; label: string }[] = [
  { key: 'status', label: 'Status' },
  { key: 'teamId', label: 'Team' },
  { key: 'assignee', label: 'Assignee' },
  { key: 'assignedBy', label: 'Assigned by' },
  { key: 'tagsAny', label: 'Tags' },
  { key: 'tagsNone', label: 'Without tags' },
  { key: 'due', label: 'Due' },
  { key: 'priority', label: 'Priority' },
  { key: 'source', label: 'Source' },
  { key: 'notebookId', label: 'Notebook' },
  { key: 'sectionId', label: 'Section' },
  { key: 'pageId', label: 'Page' },
];

interface Option {
  value: string;
  /** The full name (a subteam is "Team › Subteam"): in chips, and in search results where the nesting isn't shown. */
  label: string;
  icon?: ReactNode;
  /** The short name shown in the nested list. */
  name?: string;
  /** Nesting level in the list (0 = top). */
  depth?: number;
  /** The value of the option this one sits under: ticking the parent covers it too. */
  parent?: string;
  /** A caption that groups the options after it (a notebook); not selectable. */
  heading?: boolean;
  /** Muted text on the right (a team's member count; for assignees, open tasks). */
  hint?: string;
  /** A team heading in the Assignee menu: ticking it ticks these people (it stores their ids, never the team). */
  group?: string[];
  /** Muted text after the name in search results (a person's team or teams). */
  sub?: string;
  /** A tag or Team merged by name across workspaces: every id it has (ticking it stores them all). */
  ids?: string[];
}

/** Teams of several workspaces, one per name (the first in display order), each with every id that name has. */
function teamsByName(teams: Team[]): { team: Team; ids: string[]; parentKey?: string }[] {
  const label = (t: Team) => nameKey(teamLabel(t, teams));
  const out = new Map<string, { team: Team; ids: string[]; parentKey?: string }>();
  for (const t of orderedTeams(teams)) {
    const k = label(t);
    const e = out.get(k);
    if (e) e.ids.push(t.id);
    else {
      const parent = t.parentId ? teams.find((p) => p.id === t.parentId) : undefined;
      out.set(k, { team: t, ids: [t.id], parentKey: parent ? label(parent) : undefined });
    }
  }
  return [...out.values()];
}

/** The notebooks of the shown workspaces, with their workspace's name when several are shown. */
function useScopeNotebooks(): { workspace?: string; notebooks: Notebook[] }[] {
  const { workspaces, across, tree } = useScopeFacets();
  const utree = useUnified((s) => s.tree);
  const names = useMyWorkspaces();
  if (!utree) return [{ notebooks: tree.notebooks }];
  return workspaces.map((w) => ({
    workspace: across ? names.find((x) => x.id === w)?.name : undefined,
    notebooks: tree.notebooks.filter((n) => n.workspaceId === w),
  }));
}

function useOptions(kind: Kind): Option[] {
  // Across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4): everyone in the shown workspaces once, their
  // tags and Teams once per name, their notebooks grouped by workspace.
  const facets = useScopeFacets();
  const { members, teams, tree } = facets;
  const me = useStore((s) => s.user!.id);
  const nbGroups = useScopeNotebooks();
  const tasks = useTasks();
  const people = members.filter((m) => m.id !== me).map((m) => ({ value: m.id, label: m.name, icon: <Avatar user={m} size={16} /> }));
  switch (kind) {
    case 'status':
      return [
        { value: 'open', label: 'Open' },
        { value: 'done', label: 'Completed' },
        { value: 'any', label: 'All' },
      ];
    case 'teamId': {
      const merged = teamsByName(teams);
      const firstId = new Map(merged.map((m) => [nameKey(teamLabel(m.team, teams)), m.team.id]));
      return [
        ...merged.map(({ team: t, ids, parentKey }): Option => {
          const parent = parentKey ? firstId.get(parentKey) : undefined;
          const people = new Set(teams.filter((x) => ids.includes(x.id)).flatMap((x) => x.memberIds)).size;
          return {
            value: t.id,
            ids: ids.length > 1 ? ids : undefined,
            label: teamLabel(t, teams),
            name: t.name,
            depth: parent ? 1 : 0,
            parent,
            hint: people ? String(people) : undefined,
            icon: <LabelDot color={t.color} />,
          };
        }),
        { value: 'none', label: 'No team' },
      ];
    }
    case 'assignee': {
      // Pinned Me / Someone else / Unassigned, then everyone under their teams (subteams nested), those in no team last.
      const { groups, teamsOf } = groupAssignees(teamsByName(teams).map((m) => m.team), members.map((m) => ({ id: m.id, name: m.name })));
      const open = new Map<string, number>();
      const openTasks = Object.values(tasks).filter((t) => t.status === 'open' && t.assigneeId);
      for (const t of openTasks) open.set(t.assigneeId!, (open.get(t.assigneeId!) ?? 0) + 1);
      const byId = new Map(members.map((m) => [m.id, m]));
      const count = (n: number | undefined) => (n ? String(n) : undefined);
      const out: Option[] = [{ value: 'me', label: 'Me' }, { value: 'others', label: 'Someone else' }, { value: 'unassigned', label: 'Unassigned' }];
      for (const g of groups) {
        const headed = !!g.name;
        if (headed) {
          const ids = new Set(g.all);
          out.push({ value: g.key, label: g.name, group: g.all, depth: g.depth, icon: <LabelDot color={teams.find((t) => t.id === g.teamId)?.color ?? 'var(--text-muted)'} />, hint: count(openTasks.filter((t) => ids.has(t.assigneeId!)).length) });
        }
        for (const id of g.direct) {
          const m = byId.get(id)!;
          out.push({ value: id, label: m.name, depth: headed ? g.depth + 1 : 0, icon: <Avatar user={m} size={16} />, sub: (teamsOf.get(id) ?? []).join(', ') || undefined, hint: count(open.get(id)) });
        }
      }
      return out;
    }
    case 'assignedBy':
      return [{ value: 'me', label: 'Me' }, ...people];
    case 'tagsAny':
    case 'tagsNone':
      return facets.mergedTags.map((t) => ({ value: t.ids[0], ids: t.ids.length === 1 ? undefined : t.ids, label: t.name, icon: <LabelDot color={t.color ?? 'var(--text-muted)'} /> }));
    case 'due':
      return [
        { value: 'overdue', label: 'Overdue' },
        { value: 'today', label: 'Today or earlier' },
        { value: 'week', label: 'Next 7 days' },
        { value: 'none', label: 'No date' },
      ];
    case 'priority':
      return [
        { value: '1', label: 'Priority 1' },
        { value: '2', label: 'Priority 2' },
        { value: '3', label: 'Priority 3' },
        { value: '4', label: 'No priority' },
      ];
    case 'source':
      return [
        { value: 'notes', label: 'On pages' },
        { value: 'standalone', label: 'Standalone' },
      ];
    case 'notebookId':
      return nbGroups.flatMap((g): Option[] => [
        ...(g.workspace && g.notebooks.length ? [{ value: `ws:${g.workspace}`, label: g.workspace, heading: true }] : []),
        ...[...g.notebooks].sort((a, b) => a.position - b.position).map((n) => ({ value: n.id, label: n.name })),
      ]);
    case 'pageId': {
      // Pages with tasks first (by title), then the rest: the menu has a search box.
      const withTasks = new Set(Object.values(tasks).map((t) => t.pageId).filter(Boolean));
      const byTitle = (a: Option, b: Option) => a.label.localeCompare(b.label);
      const shownNb = new Set(nbGroups.flatMap((g) => g.notebooks.map((n) => n.id)));
      const shownSec = new Set(tree.sections.filter((x) => shownNb.has(x.notebookId)).map((x) => x.id));
      const all = tree.pages.filter((p) => shownSec.has(p.sectionId)).map((p) => ({ value: p.id, label: p.title || 'Untitled' }));
      return [...all.filter((o) => withTasks.has(o.value)).sort(byTitle), ...all.filter((o) => !withTasks.has(o.value)).sort(byTitle)];
    }
    case 'sectionId':
      // Each notebook is a caption over its sections, nested the way they are in the tree (workspaces in order).
      return nbGroups
        .flatMap((g) => [...g.notebooks].sort((a, b) => a.position - b.position))
        .flatMap((nb): Option[] => {
          const rows = sectionsInOrder(tree, nb.id);
          if (!rows.length) return [];
          return [
            { value: `notebook:${nb.id}`, label: nb.name, heading: true },
            ...rows.map(({ section, level }): Option => ({
              value: section.id,
              label: sectionPathLabel(tree, section.id, nb.name),
              name: section.name,
              depth: level - 1,
              parent: section.parentId && rows.some((r) => r.section.id === section.parentId) ? section.parentId : undefined,
            })),
          ];
        });
  }
}

const isPick = (k: Kind): k is Kind & PickKey => (PICK_KEYS as string[]).includes(k);
/** Everything but Due and Status takes several values. */
const isMulti = (k: Kind) => k !== 'due' && k !== 'status';

/** The values a kind is filtering by, and whether it's "is not". */
function valuesOf(kind: Kind, filters: Filters): { values: string[]; not: boolean } {
  if (isPick(kind)) return filters[kind];
  if (kind === 'status') return { values: filters.status === 'open' ? [] : [filters.status], not: false };
  if (kind === 'tagsAny' || kind === 'tagsNone') return { values: filters[kind], not: false };
  return { values: filters.due === 'any' ? [] : [filters.due], not: false };
}

/** The filters with one kind's values (and is / is not) replaced. */
function withValues(kind: Kind, filters: Filters, values: string[], not: boolean): Filters {
  if (isPick(kind)) return { ...filters, [kind]: values.length ? { values, not } : NO_PICK };
  if (kind === 'status') return { ...filters, status: (values[0] ?? 'open') as Filters['status'] };
  if (kind === 'tagsAny' || kind === 'tagsNone') return { ...filters, [kind]: values };
  return { ...filters, due: (values[0] ?? 'any') as Filters['due'] };
}

/** The options for one filter kind: tick several, or flip the whole condition to "is not". */
export function KindMenu({ kind, filters, onChange }: { kind: Kind; filters: Filters; onChange: (f: Filters) => void }) {
  const options = useOptions(kind);
  const teams = useScopeFacets().teams;
  const current = valuesOf(kind, filters);
  // "Is not" with nothing ticked yet isn't stored in the filters, so the menu remembers it meanwhile.
  const [pendingNot, setPendingNot] = useState(current.not);
  const [query, setQuery] = useState('');
  const not = current.values.length ? current.not : pendingNot;
  const write = (values: string[], n = not) => onChange(withValues(kind, filters, values, n));

  if (!options.length)
    return <div className="menu-pad muted small">{kind === 'teamId' ? 'No teams yet. Owners and admins add them in Settings → Teams.' : isMulti(kind) ? 'Nothing to pick yet.' : 'Nothing to pick.'}</div>;

  // Due: one choice, and picking it closes the menu.
  if (!isMulti(kind))
    return (
      <>
        {options.map((o) => (
          <MenuItem key={o.value} checked={(kind === 'status' ? filters.status : current.values[0]) === o.value} onSelect={() => write([o.value])}>
            {o.label}
          </MenuItem>
        ))}
      </>
    );

  const q = query.trim().toLowerCase();
  // Searching flattens the list (matches show their full name); otherwise the hierarchy shows.
  // (A person in two teams is in the list twice; a search lists them once, with their teams in muted text.)
  const seen = new Set<string>();
  const shown = q
    ? options.filter((o) => {
        if (o.heading || o.group || !`${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q) || seen.has(o.value)) return false;
        seen.add(o.value);
        return true;
      })
    : options;
  const pickable = [...new Map(shown.filter((o) => !o.heading && !o.group).map((o) => [o.value, o])).values()];
  const idsOf = (o: Option) => o.ids ?? [o.value];
  const isOn = (o: Option) => idsOf(o).some((id) => current.values.includes(id));
  const parentOf = new Map(options.filter((o) => o.parent).map((o) => [o.value, o.parent!]));
  /** Covered by a ticked parent (a subteam with "Include subteams" on, a subsection), without being ticked itself. */
  const coveredByParent = (v: string) => {
    if (kind === 'teamId' && !filters.includeSubteams) return false;
    const byValue = new Map(options.map((o) => [o.value, o]));
    for (let p = parentOf.get(v), guard = 0; p && guard < 5; p = parentOf.get(p), guard++) if (byValue.get(p) ? isOn(byValue.get(p)!) : current.values.includes(p)) return true;
    return false;
  };
  const toggle = (o: Option) => write(toggleNamed(current.values, idsOf(o)));
  const hasSubteams = kind === 'teamId' && teams.some((t) => t.parentId && current.values.includes(t.parentId));
  const canNegate = isPick(kind);
  return (
    <div className="fp">
      {canNegate && (
        <div className="fp-mode" role="group" aria-label="Match">
          <button
            type="button"
            aria-pressed={!not}
            onClick={(e) => {
              e.stopPropagation();
              setPendingNot(false);
              write(current.values, false);
            }}
          >
            Is
          </button>
          <button
            type="button"
            aria-pressed={not}
            className="is-not"
            onClick={(e) => {
              e.stopPropagation();
              setPendingNot(true);
              write(current.values, true);
            }}
          >
            Is not
          </button>
        </div>
      )}
      {new Set(options.filter((o) => !o.heading && !o.group).map((o) => o.value)).size > 7 && (
        <label className="fp-search">
          <Search size={13} />
          <input
            type="search"
            placeholder="Search…"
            aria-label="Search options"
            value={query}
            autoFocus={typeof window !== 'undefined' && !window.matchMedia('(pointer: coarse)').matches}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      <div className="fp-bulk">
        <span className="muted small">{current.values.length ? `${current.values.length} ${not ? 'left out' : 'selected'}` : 'None selected'}</span>
        <span>
          <button type="button" className="fp-link" disabled={!pickable.length || pickable.every(isOn)} onClick={(e) => { e.stopPropagation(); write([...new Set([...current.values, ...pickable.flatMap(idsOf)])]); }}>
            Select all
          </button>
          <button type="button" className="fp-link" disabled={!current.values.length} onClick={(e) => { e.stopPropagation(); write([]); }}>
            Clear
          </button>
        </span>
      </div>
      <div className="fp-list">
        {shown.map((o, i) => {
          if (o.heading) return <div key={o.value} className="fp-head">{o.label}</div>;
          // A team heading in the Assignee menu: all, some or none of its people ticked.
          const tick = o.group ? tickState(o.group, current.values) : null;
          const checked = tick ? tick === 'all' : isOn(o);
          const partial = tick === 'some';
          const covered = !checked && !partial && !q && coveredByParent(o.value);
          const depth = q ? 0 : (o.depth ?? 0);
          return (
            <button
              key={`${i}-${o.value}`}
              type="button"
              role="menuitemcheckbox"
              aria-checked={checked}
              className={`menu-item fp-opt ${depth ? 'fp-nested' : ''} ${o.group ? 'fp-team' : ''}`}
              data-team-heading={o.group ? o.label : undefined}
              style={depth ? ({ '--d': depth } as React.CSSProperties) : undefined}
              title={covered ? 'Included with the one above' : undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (o.group) write(toggleGroup(o.group, current.values));
                else toggle(o);
              }}
            >
              <span className={`fp-box ${checked ? 'is-on' : ''} ${partial ? 'is-covered' : ''} ${covered ? 'is-covered' : ''} ${not ? 'is-not' : ''}`}>
                {partial ? <Minus size={11} strokeWidth={3} /> : (checked || covered) && (not ? <X size={11} strokeWidth={3} /> : <Check size={11} strokeWidth={3} />)}
              </span>
              {o.icon && <span className="menu-icon">{o.icon}</span>}
              <span className="menu-label">{q ? o.label : (o.name ?? o.label)}{q && o.sub && <span className="muted small"> · {o.sub}</span>}</span>
              {o.hint && !q && <span className="menu-hint" title={kind === 'assignee' ? `${o.hint} open task${o.hint === '1' ? '' : 's'}` : `${o.hint} ${o.hint === '1' ? 'person' : 'people'}`}>{o.hint}</span>}
            </button>
          );
        })}
        {!pickable.length && <div className="menu-pad muted small">No matches.</div>}
      </div>
      {hasSubteams && (
        <>
          <MenuSeparator />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={filters.includeSubteams}
            className="menu-item fp-opt"
            onClick={(e) => {
              e.stopPropagation();
              onChange({ ...filters, includeSubteams: !filters.includeSubteams });
            }}
          >
            <span className={`fp-box ${filters.includeSubteams ? 'is-on' : ''}`}>{filters.includeSubteams && <Check size={11} strokeWidth={3} />}</span>
            <span className="menu-label">Include subteams</span>
          </button>
        </>
      )}
    </div>
  );
}

/** "Alice, Bob" · "Alice, Bob +2" · "Sam"; a team filter without its subteams says "only". */
export function useValueLabel(kind: Kind, filters: Filters): string {
  const options = useOptions(kind);
  const { values } = valuesOf(kind, filters);
  const name = (x: string) => options.find((o) => o.value === x || o.ids?.includes(x))?.label ?? 'Unknown';
  // A tag or Team picked in several workspaces is one name.
  const names = [...new Set(values.map(name))];
  const text = names.length > 2 ? `${names[0]}, ${names[1]} +${names.length - 2}` : names.join(', ');
  return kind === 'teamId' && filters.includeSubteams === false && !values.every((v) => v === 'none') ? `${text} only` : text;
}

/** The word between a chip's name and its values. */
const joinerOf = (kind: Kind, filters: Filters) => (kind === 'tagsAny' ? 'is any of' : kind === 'tagsNone' ? '' : valuesOf(kind, filters).not ? 'is not' : 'is');

function FilterChip({ kind, filters, onChange }: { kind: Kind; filters: Filters; onChange: (f: Filters) => void }) {
  const label = KINDS.find((k) => k.key === kind)!.label;
  const value = useValueLabel(kind, filters);
  const joiner = joinerOf(kind, filters);
  const not = valuesOf(kind, filters).not;
  return (
    <span className={`filter-chip ${not ? 'is-not' : ''}`} data-filter={kind}>
      <Dropdown buttonClass="filter-chip-btn" title={`${label} filter`} trigger={<><span className="filter-chip-key">{label}</span>{not ? <span className="filter-chip-not"> {joiner} </span> : ' '}<span className="filter-chip-val truncate">{value}</span></>}>
        <div className="menu filter-menu">
          <KindMenu kind={kind} filters={filters} onChange={onChange} />
        </div>
      </Dropdown>
      <button type="button" className="filter-chip-x" aria-label={`Remove ${label} filter`} onClick={() => onChange(withoutFilter(filters, kind))}>
        <X size={12} />
      </button>
    </span>
  );
}

/** Add filter: pick a kind, then values, in one popover. */
function AddFilter({ filters, onChange, active, kinds }: { filters: Filters; onChange: (f: Filters) => void; active: Kind[]; kinds: typeof KINDS }) {
  if (kinds.every((k) => active.includes(k.key))) return null;
  return (
    <Dropdown buttonClass="add-filter" title="Add filter" trigger={<><Plus size={14} /> <span>Filter</span></>}>
      {(close) => <AddFilterMenu filters={filters} onChange={onChange} active={active} close={close} kinds={kinds} />}
    </Dropdown>
  );
}

export function AddFilterMenu({ filters, onChange, active, close, kinds = KINDS }: { filters: Filters; onChange: (f: Filters) => void; active: Kind[]; close: () => void; kinds?: typeof KINDS }) {
  const [kind, setKind] = useState<Kind | null>(null);
  const available = kinds.filter((k) => !active.includes(k.key) || k.key === kind);
  return (
    <div className="menu filter-menu">
      {kind ? (
        <>
          <button type="button" className="menu-item menu-back" onClick={() => setKind(null)}>
            <span className="menu-icon"><ChevronLeft size={15} /></span>
            <span className="menu-label">{KINDS.find((k) => k.key === kind)!.label}</span>
          </button>
          <MenuSeparator />
          <KindMenu
            kind={kind}
            filters={filters}
            onChange={(f) => {
              onChange(f);
              if (!isMulti(kind)) {
                setKind(null);
                close();
              }
            }}
          />
        </>
      ) : (
        <>
          <MenuLabel>Filter by</MenuLabel>
          {available.map((k) => (
            <MenuItem key={k.key} keepOpen onSelect={() => setKind(k.key)}>
              {k.label}
            </MenuItem>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * The chips in the filter bar: one per active condition, then "+ Filter". `hide`: kinds that don't apply to the view
 * (Today and My Tasks are mine by their base: no Assignee chip). `lead`: chips before them (Me, search).
 */
export function FilterChips({ filters, onChange, hide = [], lead }: { filters: Filters; onChange: (f: Filters) => void; hide?: Kind[]; lead?: ReactNode }) {
  const active = activeKinds(filters).filter((k) => !hide.includes(k));
  const kinds = KINDS.filter((k) => !hide.includes(k.key));
  return (
    <>
      {lead}
      {active.map((k) => (
        <FilterChip key={k} kind={k} filters={filters} onChange={onChange} />
      ))}
      <AddFilter filters={filters} onChange={onChange} active={active} kinds={kinds} />
    </>
  );
}

/** The filters without one kind (the team filter's "include subteams" resets with it). */
export const withoutFilter = (filters: Filters, kind: Kind): Filters => ({
  ...filters,
  [kind]: DEFAULT_FILTERS[kind],
  ...(kind === 'teamId' ? { includeSubteams: true } : {}),
});

/** All the filter conditions cleared, Status back to Open (the search text stays). */
export const clearedFilters = (filters: Filters): Filters => ({ ...DEFAULT_FILTERS, q: filters.q });

/** The active filter kinds, in the bar's order. */
export const activeKinds = (filters: Filters): Kind[] => activeFilterKeys(filters).filter((k): k is Kind => KINDS.some((x) => x.key === k));

/** How many values a kind is filtering by (the ribbon's count badge). */
export const valueCount = (kind: Kind, filters: Filters): number => valuesOf(kind, filters).values.length;

function SummaryPart({ kind, filters }: { kind: Kind; filters: Filters }) {
  const value = useValueLabel(kind, filters);
  const joiner = joinerOf(kind, filters) === 'is not' ? ' is not ' : ': ';
  return (
    <span className="filter-summary-part" data-filter={kind}>
      {KINDS.find((k) => k.key === kind)!.label}
      {joiner}
      {value}
    </span>
  );
}

/** The active filters in words ("Tags: Urgent"), for the empty state and a saved view's subtitle. */
export function useFilterWords(filters: Filters): string[] {
  const active = activeKinds(filters);
  // One label hook per kind, always called in the same order.
  const labels = KINDS.map((k) => [k.key, useValueLabel(k.key, filters)] as const); // eslint-disable-line react-hooks/rules-of-hooks
  return active.map((k) => {
    const value = labels.find(([key]) => key === k)![1];
    const label = KINDS.find((x) => x.key === k)!.label;
    return `${label}${joinerOf(k, filters) === 'is not' ? ' is not ' : ': '}${value}`;
  });
}

/** Desktop: the active filters in words next to the result count (the ribbon sets them). */
export function FilterSummary({ filters, viewName }: { filters: Filters; viewName?: string }) {
  const active = activeKinds(filters);
  if (!active.length && !viewName) return null;
  return (
    <span className="filter-summary" aria-label="Active filters">
      {viewName && <span className="filter-summary-part">View: {viewName}</span>}
      {active.map((k) => (
        <SummaryPart key={k} kind={k} filters={filters} />
      ))}
    </span>
  );
}
