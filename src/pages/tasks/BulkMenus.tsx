// Bulk Assign and Tags for tasks from several workspaces (docs/rewrite/tasks-workspaces-calendar.md §4). Members and
// tags belong to a workspace: Assign lists everyone in the selected tasks' workspaces and disables people who aren't in
// all of them ("Not in <Workspace>"); Tags lists tag names, and each task gets the tag of that name in its own
// workspace (existing tags only: a task whose workspace has no tag of that name is skipped and counted).
import { useMemo, useState } from 'react';
import { UserX } from 'lucide-react';
import { useStore } from '../../store.ts';
import { lookupTask, updateTask } from '../../store/tasks.ts';
import { taskHistory } from '../../store/taskHistory.ts';
import { toast } from '../../store/toasts.ts';
import { Avatar, MenuItem, MenuLabel } from '../../components/ui.tsx';
import { LabelDot } from '../../components/Labels.tsx';
import { t } from '../../i18n/index.ts';
import type { Task } from '../../../shared/types.ts';
import { assignableAcross, mergeByName, nameKey } from './scope.ts';
import { usePeopleOf } from './scopeFacets.ts';
import { useMyWorkspaces } from './WorkspaceChips.tsx';
import { editableTargets, reportSkipped } from './rights.ts';
import { bulkSet } from './taskActions.ts';

function useTargets(ids: readonly string[]): Task[] {
  return useMemo(() => editableTargets(ids).ids.map((id) => lookupTask(id)).filter((x): x is Task => !!x), [ids]);
}

export function BulkAssignMenu({ ids }: { ids: string[] }) {
  const tasks = useTargets(ids);
  const wsIds = useMemo(() => [...new Set(tasks.map((x) => x.workspaceId))], [tasks]);
  const people = usePeopleOf(wsIds);
  const me = useStore((s) => s.user?.id);
  const names = useMyWorkspaces();
  const [q, setQ] = useState('');
  const membersByWs = useMemo(() => Object.fromEntries(wsIds.map((w) => [w, (people[w]?.members ?? []).filter((m) => m.role !== 'viewer')])), [wsIds, people]);
  const rows = assignableAcross(membersByWs, wsIds);
  const query = q.trim().toLowerCase();
  const shown = query ? rows.filter((r) => `${r.member.name} ${r.member.email}`.toLowerCase().includes(query)) : rows;
  const wsName = (id: string) => names.find((w) => w.id === id)?.name ?? '';
  const assign = (assigneeId: string | null) => bulkSet(ids, { assigneeId }, t('tasks.bulk.reassigned'));
  return (
    <div className="menu" data-testid="bulk-assign-menu">
      {rows.length > 6 && (
        <div className="menu-pad">
          <input autoFocus className="input input-sm" placeholder={t('tasks.bulk.searchPeople')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <MenuLabel>{t('tasks.bulk.assignTo')}</MenuLabel>
      {shown.map(({ member, missing }) => (
        <MenuItem
          key={member.id}
          icon={<Avatar user={member} size={18} />}
          disabled={missing.length > 0}
          note={missing.length ? t('tasks.bulk.notMember', { workspace: missing.map(wsName).join(', ') }) : undefined}
          onSelect={() => assign(member.id)}
        >
          {member.id === me ? t('tasks.bulk.me', { name: member.name }) : member.name}
        </MenuItem>
      ))}
      <MenuItem icon={<UserX size={16} />} onSelect={() => assign(null)}>
        {t('tasks.bulk.unassigned')}
      </MenuItem>
    </div>
  );
}

export function BulkTagMenu({ ids }: { ids: string[] }) {
  const tasks = useTargets(ids);
  const wsIds = useMemo(() => [...new Set(tasks.map((x) => x.workspaceId))], [tasks]);
  const people = usePeopleOf(wsIds);
  const order = useMyWorkspaces();
  const [q, setQ] = useState('');
  const sorted = useMemo(() => [...wsIds].sort((a, b) => order.findIndex((w) => w.id === a) - order.findIndex((w) => w.id === b)), [wsIds, order]);
  const merged = useMemo(() => mergeByName(sorted.map((w) => ({ wsId: w, items: people[w]?.tags ?? [] }))).sort((a, b) => a.name.localeCompare(b.name)), [sorted, people]);
  const query = q.replace(/^#+/, '').trim().toLowerCase();
  const shown = query ? merged.filter((m) => m.key.includes(query)) : merged;
  // Fresh copies, so ticking several names in a row builds on the last change.
  const current = () => tasks.map((x) => lookupTask(x.id) ?? x);
  const has = (x: Task, name: string) => {
    const id = merged.find((m) => m.key === nameKey(name))?.byWs[x.workspaceId];
    return !!id && x.tagIds.includes(id);
  };
  const toggle = (name: string) => {
    reportSkipped(editableTargets(ids).skipped);
    const list = current();
    const tag = merged.find((m) => m.key === nameKey(name));
    if (!tag) return;
    const allHave = list.every((x) => has(x, name));
    let missing = 0;
    const changes: { id: string; from: string[]; to: string[] }[] = [];
    for (const x of list) {
      const id = tag.byWs[x.workspaceId];
      if (!id) {
        if (!allHave) missing++;
        continue;
      }
      const next = allHave ? x.tagIds.filter((v) => v !== id) : x.tagIds.includes(id) ? x.tagIds : [...x.tagIds, id];
      if (next.length !== x.tagIds.length) changes.push({ id: x.id, from: x.tagIds, to: next });
    }
    const apply = (side: 'from' | 'to') => Promise.all(changes.map((c) => updateTask(c.id, { tagIds: c[side] }, { silent: true })));
    const entry = changes.length ? taskHistory.record({ undo: () => apply('from'), redo: () => apply('to') }) : null;
    void apply('to');
    if (missing) toast(t('tasks.bulk.tagMissing', { count: missing, name: tag.name }));
    else if (list.length > 1)
      toast(t('tasks.bulk.tagsChanged', { count: list.length }), {
        ...(entry && { action: { label: t('tasks.bulk.undo'), run: () => taskHistory.undoEntry(entry) } }),
      });
  };
  return (
    <div className="menu tag-menu" data-testid="bulk-tag-menu">
      <div className="menu-pad">
        <input autoFocus className="input input-sm" placeholder={t('tasks.bulk.findTag')} aria-label={t('tasks.bulk.findTag')} value={q} maxLength={40} onChange={(e) => setQ(e.target.value)} />
      </div>
      {shown.map((m) => {
        const list = current();
        const all = list.length > 0 && list.every((x) => has(x, m.name));
        const where = sorted.filter((w) => !m.byWs[w]);
        return (
          <MenuItem
            key={m.key}
            keepOpen
            icon={<LabelDot color={m.color ?? 'var(--text-muted)'} />}
            checked={all}
            note={where.length ? t('tasks.bulk.notMember', { workspace: where.map((w) => order.find((o) => o.id === w)?.name ?? '').join(', ') }) : undefined}
            onSelect={() => toggle(m.name)}
          >
            {m.name}
          </MenuItem>
        );
      })}
      {!shown.length && <div className="menu-pad muted small">{merged.length ? t('tasks.bulk.noMatches') : t('tasks.bulk.noTags')}</div>}
    </div>
  );
}
