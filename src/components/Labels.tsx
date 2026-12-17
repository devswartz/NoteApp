// Tags and teams on tasks: chips for rows, and the pickers used by task details and quick add.
import { useState, type RefObject } from 'react';
import { Ban, Plus, Tag as TagIcon, Users, X } from 'lucide-react';
import { post } from '../api.ts';
import { errorToast, loadTags, updateTask, useStore } from '../store.ts';
import { orderedTeams, teamLabel } from '../lib/taskViews.ts';
import type { Tag, Task } from '../../shared/types.ts';
import { lineTags } from '../lib/taskTagChips.ts';
import { t } from '../i18n/index.ts';
import { Dropdown, MenuItem, MenuLabel, MenuSeparator, Popover } from './ui.tsx';

export function LabelDot({ color }: { color: string }) {
  return <span className="label-dot" style={{ background: color }} aria-hidden />;
}

/** A tag chip, tinted with the tag's colour. */
export function TagChip({ tag }: { tag: Tag }) {
  return (
    <span className="chip tag-chip" style={{ ['--tag' as string]: tag.color }} title={t('tags.tag', { name: tag.name })}>
      {tag.name}
    </span>
  );
}

/** Team badge and tag chips for a task row (unknown ids, e.g. just deleted, are skipped). `editable`: the tags open
 *  the tag picker in place (and an empty tag chip shows on hover), for tasks of the current workspace. */
export function TaskLabels({ task, editable }: { task: Task; editable?: boolean }) {
  const team = useStore((s) => (task.teamId ? s.teams.find((t) => t.id === task.teamId) : undefined));
  const teams = useStore((s) => s.teams);
  const tags = useStore((s) => s.tags);
  const own = (task.tagIds ?? []).map((id) => tags.find((t) => t.id === id)).filter((t): t is Tag => !!t);
  const sameWs = useStore((s) => s.wsId === task.workspaceId);
  const canPick = !!editable && sameWs;
  if (!team && !own.length && !canPick) return null;
  return (
    <>
      {team && (
        <span className="chip team-badge" style={{ ['--tag' as string]: team.color }} title={`Team: ${teamLabel(team, teams)}`}>
          <Users size={11} /> <span className="truncate">{teamLabel(team, teams)}</span>
        </span>
      )}
      {canPick ? (
        <Dropdown
          trigger={own.length ? own.map((t) => <TagChip key={t.id} tag={t} />) : <TagIcon size={12} />}
          buttonClass={own.length ? 'task-tags task-tags-btn' : 'chip chip-btn chip-empty chip-tags-empty'}
          title={own.length ? t('tags.change') : t('tags.add')}
        >
          <TagMenu value={task.tagIds ?? []} onChange={(tagIds) => void updateTask(task.id, { tagIds })} />
        </Dropdown>
      ) : (
        own.length > 0 && (
          <span className="task-tags">
            {own.map((t) => (
              <TagChip key={t.id} tag={t} />
            ))}
          </span>
        )
      )}
    </>
  );
}

/** Create a tag (or get the existing one with that name). Anyone who can edit may. */
export async function ensureTag(name: string): Promise<Tag | null> {
  const { wsId, tags } = useStore.getState();
  const clean = name.replace(/^#+/, '').trim().slice(0, 40);
  if (!wsId || !clean) return null;
  const existing = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  try {
    const tag = await post<Tag>(`/workspaces/${wsId}/tags`, { name: clean });
    useStore.setState((s) => ({ tags: s.tags.some((t) => t.id === tag.id) ? s.tags : [...s.tags, tag].sort((a, b) => a.name.localeCompare(b.name)) }));
    void loadTags();
    return tag;
  } catch (e) {
    errorToast(e);
    return null;
  }
}

/** Multi-select tag picker with "Create tag" from the search box (docs/design/task-tag-picker.md): Enter ticks the tag
 *  whose name is typed in full, or creates it; ↓ moves to the list. */
export function TagMenu({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const tags = useStore((s) => s.tags);
  const [q, setQ] = useState('');
  const query = q.replace(/^#+/, '').trim();
  const shown = tags.filter((t) => !query || t.name.toLowerCase().includes(query.toLowerCase()));
  const exactTag = tags.find((x) => x.name.toLowerCase() === query.toLowerCase());
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const create = async () => {
    const tag = await ensureTag(query);
    if (tag && !value.includes(tag.id)) onChange([...value, tag.id]);
    setQ('');
  };
  return (
    <div className="menu tag-menu" data-testid="tag-menu">
      <div className="menu-pad">
        <input
          autoFocus
          className="input input-sm"
          placeholder={t('tags.findOrCreate')}
          aria-label={t('tags.findOrCreate')}
          value={q}
          maxLength={40}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query) {
              e.preventDefault();
              if (exactTag) {
                toggle(exactTag.id);
                setQ('');
              } else void create();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              e.currentTarget.closest('.tag-menu')?.querySelector<HTMLElement>('.menu-item')?.focus();
            }
          }}
        />
      </div>
      {shown.map((tag) => (
        <MenuItem key={tag.id} keepOpen icon={<LabelDot color={tag.color} />} checked={value.includes(tag.id)} onSelect={() => toggle(tag.id)}>
          {tag.name}
        </MenuItem>
      ))}
      {query && !exactTag && (
        <MenuItem keepOpen icon={<Plus size={15} />} onSelect={() => void create()}>
          {t('tags.create', { name: query })}
        </MenuItem>
      )}
      {!shown.length && !query && <div className="menu-pad muted small">{t('tags.noneYet')}</div>}
    </div>
  );
}

/** The task's tags as chips with an ✕ each, and "Add tag" opening the picker (task details). Read-only: plain chips. */
export function TagsField({ task, canEdit, tags: known }: { task: Task; canEdit: boolean; /** The task's workspace's tags (default: the open workspace's). */ tags?: Tag[] }) {
  const current = useStore((s) => s.tags);
  const tags = known ?? current;
  const own = (task.tagIds ?? []).map((id) => tags.find((x) => x.id === id)).filter((x): x is Tag => !!x);
  const ids = own.map((x) => x.id);
  return (
    <div className="prop-tag-field" role="group" aria-label={t('tags.listLabel')}>
      {own.map((tag) =>
        canEdit ? (
          <span key={tag.id} className="chip tag-chip tag-chip-removable" style={{ ['--tag' as string]: tag.color }} title={t('tags.tag', { name: tag.name })}>
            {tag.name}
            <button type="button" className="tag-chip-x" aria-label={t('tags.remove', { name: tag.name })} onClick={() => void updateTask(task.id, { tagIds: ids.filter((x) => x !== tag.id) })}>
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        ) : (
          <TagChip key={tag.id} tag={tag} />
        ),
      )}
      {canEdit ? (
        <Dropdown buttonClass="chip chip-btn chip-empty tag-add-btn" title={t('tags.add')} trigger={<><Plus size={12} aria-hidden="true" /> {t('tags.add')}</>} nameFromContent>
          <TagMenu value={ids} onChange={(tagIds) => void updateTask(task.id, { tagIds })} />
        </Dropdown>
      ) : (
        !own.length && <span className="muted">{t('tags.none')}</span>
      )}
    </div>
  );
}

/** The picker as a popover opened from a menu item ("Tags…") on a task line or a Tasks row: at `point` or on `anchor`. */
export function TaskTagsPopover({ task, open, onClose, anchor, point }: { task: Task; open: boolean; onClose: () => void; anchor?: RefObject<HTMLElement | null>; point?: { x: number; y: number } | null }) {
  const ref = { current: null } as RefObject<HTMLElement | null>;
  return (
    <Popover anchor={anchor ?? ref} point={point ?? undefined} open={open} onClose={onClose}>
      <TagMenu value={task.tagIds ?? []} onChange={(tagIds) => void updateTask(task.id, { tagIds })} />
    </Popover>
  );
}

/** Single-select team picker: teams with their subteams indented, then "No team". */
export function TeamMenu({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const teams = useStore((s) => s.teams);
  return (
    <div className="menu">
      {teams.length ? (
        <>
          <MenuLabel>Team</MenuLabel>
          {orderedTeams(teams).map((t) => (
            <MenuItem key={t.id} icon={<LabelDot color={t.color} />} checked={value === t.id} onSelect={() => onChange(t.id)}>
              <span className={t.parentId ? 'menu-indent' : undefined}>{t.name}</span>
            </MenuItem>
          ))}
          <MenuSeparator />
        </>
      ) : (
        <div className="menu-pad muted small">No teams yet. Owners and admins add them in Settings → Teams.</div>
      )}
      {value && (
        <MenuItem icon={<Ban size={15} />} onSelect={() => onChange(null)}>
          No team
        </MenuItem>
      )}
    </div>
  );
}

/** The tags on a task line on a page: up to three chips, then "+N" (all names in its tooltip). Clicking opens the tag
 *  picker, as on a Tasks view row; read-only (or another workspace's task) it is plain chips. Not part of the text. */
export function TaskLineTags({ task, editable }: { task: Task; editable?: boolean }) {
  const tags = useStore((s) => s.tags);
  const sameWs = useStore((s) => s.wsId === task.workspaceId);
  const { shown, more, title } = lineTags(task.tagIds, tags);
  const canPick = !!editable && sameWs;
  if (!shown.length && !canPick) return null;
  const chips = (
    <>
      {shown.map((t) => (
        <TagChip key={t.id} tag={t} />
      ))}
      {more > 0 && (
        <span className="chip tag-chip tag-more" title={title}>
          +{more}
        </span>
      )}
    </>
  );
  if (!editable || !sameWs) {
    return (
      <span className="task-tags task-line-tags" contentEditable={false} title={title}>
        {chips}
      </span>
    );
  }
  return (
    <Dropdown
      trigger={shown.length ? chips : <Plus size={12} aria-hidden="true" />}
      buttonClass={shown.length ? 'task-tags task-tags-btn task-line-tags' : 'chip chip-btn chip-empty task-line-tag-add'}
      title={shown.length ? `${t('tags.change')}: ${title}` : t('tags.add')}
    >
      <TagMenu value={task.tagIds ?? []} onChange={(tagIds) => void updateTask(task.id, { tagIds })} />
    </Dropdown>
  );
}
