import { useMemo, useState } from 'react';
import { CalendarDays, Flag, Repeat, Tag as TagIcon, UserRound, Users, FileText } from 'lucide-react';
import { createTask, newTaskAudience, ui, useStore, useUnified } from '../store.ts';
import { newTaskTarget } from '../store/unified.ts';
import { parseQuickAdd } from '../../shared/quickadd.ts';
import { describeRecurrence } from '../../shared/dates.ts';
import { Avatar, Dropdown, Kbd, Modal } from './ui.tsx';
import { resolveMember, resolveTags, resolveTeam } from './TaskRow.tsx';
import { ensureTag, LabelDot, TagMenu, TeamMenu } from './Labels.tsx';
import { teamLabel } from '../lib/taskViews.ts';
import { AssigneeMenu, DueMenu, PRIORITY_COLORS, PriorityMenu } from './TaskControls.tsx';
import { describeDue, formatTime } from '../lib/format.ts';
import type { Priority } from '../../shared/types.ts';
import '../styles/tasks.css'; // .qa-keys (hidden on phones), quick-add touch targets
import { AudiencePicker, WorkspacePicker } from '../pages/tasks/AudiencePicker.tsx';
import { useShowWorkspaces } from '../pages/tasks/WorkspaceChips.tsx';
import { defaultPlacement, placeStandalone, type Placement } from '../pages/tasks/newTask.ts';
import { useWsPeople } from '../pages/tasks/wsPeople.ts';

/** Global quick-add (Q). Parses natural language as you type. */
export function QuickAdd() {
  const defaults = useStore((s) => s.quickAdd);
  if (!defaults) return null;
  return <QuickAddInner key={JSON.stringify(defaults)} />;
}

function QuickAddInner() {
  const defaults = useStore((s) => s.quickAdd)!;
  const me = useStore((s) => s.user!.id);
  const currentWs = useStore((s) => s.wsId);
  // Unified workspaces: a standalone task goes to the last-used workspace (changeable here) and is seen by its
  // creator and assignee unless widened; a task on a page goes to the page's workspace and follows the page.
  const unified = useUnified((s) => s.unified === true);
  const showWs = useShowWorkspaces();
  const standalone = !defaults.pageId;
  const [placement, setPlacement] = useState<Placement | null>(() => (standalone ? defaultPlacement() : null));
  // Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4): one workspace shown, the task goes there;
  // several (or all), the user picks among the shown ones they can add to (starting on the last one used). The chip
  // always names where it goes.
  const [target] = useState(() => newTaskTarget());
  const taskWs = (standalone && unified && placement?.workspaceId) || currentWs || '';
  const elsewhere = taskWs !== currentWs;
  const people = useWsPeople(taskWs);
  const members = people.members;
  const page = useStore((s) => (defaults.pageId ? s.tree.pages.find((p) => p.id === defaults.pageId) : undefined));
  const [text, setText] = useState(defaults.text ?? '');
  const [desc, setDesc] = useState('');
  // Manual overrides from the pickers take precedence over parsed values.
  const [due, setDue] = useState<string | null | undefined>(defaults.dueDate ?? undefined);
  const [assignee, setAssignee] = useState<string | null | undefined>(defaults.assigneeId ?? undefined);
  const [priority, setPriority] = useState<Priority | undefined>();
  const [team, setTeam] = useState<string | null | undefined>();
  const [pickedTags, setPickedTags] = useState<string[]>([]);
  const teams = people.teams;
  const tags = people.tags;
  const parsed = useMemo(() => parseQuickAdd(text), [text]);
  const parsedAssignee = parsed.assignee ? resolveMember(parsed.assignee, members, me) : undefined;
  const parsedTeam = parsed.team ? resolveTeam(parsed.team, teams) : undefined;
  const teamId = team !== undefined ? team : (parsedTeam ?? null);
  const teamObj = teams.find((t) => t.id === teamId);
  // Tags typed as #name: existing ones are shown as chips; new ones are created when the task is added.
  const typedTags = parsed.tags.map((n) => tags.find((t) => t.name.toLowerCase() === n.toLowerCase()) ?? { id: '', name: n, color: 'var(--text-muted)' });

  const final = {
    dueDate: due !== undefined ? due : parsed.dueDate,
    assigneeId: assignee !== undefined ? assignee : parsedAssignee ?? me,
    priority: priority ?? parsed.priority ?? 4,
  };
  const assigneeMember = members.find((m) => m.id === final.assigneeId);

  const submit = async (keepOpen: boolean) => {
    let title = parsedAssignee || !parsed.assignee ? parsed.title : parsed.title + ' @' + parsed.assignee;
    if (parsed.team && !parsedTeam) title += ' +' + parsed.team;
    if (!title.trim()) return;
    // Tags are made in the current workspace; in another one, typed #tags stay in the title.
    if (elsewhere && parsed.tags.length) title += ' ' + parsed.tags.map((t) => '#' + t).join(' ');
    const typed = parsed.tags.length && !elsewhere ? await resolveTags(parsed.tags, ensureTag) : [];
    const input = {
      teamId,
      tagIds: elsewhere ? [] : [...new Set([...pickedTags, ...typed])],
      title: title.trim(),
      description: desc,
      dueDate: final.dueDate,
      dueTime: parsed.dueTime,
      priority: final.priority as Priority,
      recurrence: parsed.recurrence,
      assigneeId: final.assigneeId,
      pageId: defaults.pageId ?? null,
    };
    const [placed, opts] = standalone ? placeStandalone(input, placement) : [input, {}];
    void createTask(placed, opts);
    if (keepOpen) {
      setText('');
      setDesc('');
      setPickedTags([]);
    } else ui.closeQuickAdd();
  };

  // Highlight recognised tokens inside the input via an overlay.
  const highlighted = useMemo(() => {
    const out: React.ReactNode[] = [];
    let i = 0;
    for (const tk of parsed.tokens) {
      if (tk.kind === 'assignee' && !parsedAssignee) continue;
      if (tk.kind === 'team' && !parsedTeam) continue;
      out.push(text.slice(i, tk.start));
      out.push(
        <mark key={tk.start} className={`qa-token qa-${tk.kind}`}>
          {text.slice(tk.start, tk.end)}
        </mark>,
      );
      i = tk.end;
    }
    out.push(text.slice(i));
    return out;
  }, [parsed, text, parsedAssignee, parsedTeam]);

  return (
    <Modal open onClose={ui.closeQuickAdd} className="quick-add" label="Quick add task">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(false);
        }}
      >
        <div className="qa-input-wrap">
          <div className="qa-highlight" aria-hidden>
            {highlighted}
          </div>
          <input
            autoFocus
            className="qa-input"
            placeholder={
              // The long example is clipped on phones; a shorter one shows the same syntax.
              window.matchMedia('(max-width: 760px)').matches ? 'e.g. Call Sam tomorrow 3pm p1' : 'e.g. Review proposal tomorrow 3pm p1 @alex every week'
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void submit(true);
              }
            }}
          />
        </div>
        <textarea className="qa-desc" placeholder="Description" rows={1} value={desc} onChange={(e) => setDesc(e.target.value)} />
        <div className="qa-chips">
          <Dropdown buttonClass={`chip chip-btn ${final.dueDate ? 'chip-active' : ''}`} trigger={<><CalendarDays size={13} />{final.dueDate ? describeDue(final.dueDate) : 'Due date'}{parsed.dueTime && final.dueDate ? ` ${formatTime(parsed.dueTime)}` : ''}</>}>
            <DueMenu value={final.dueDate} onChange={setDue} />
          </Dropdown>
          <Dropdown buttonClass={`chip chip-btn ${final.priority < 4 ? 'chip-active' : ''}`} trigger={<><Flag size={13} color={PRIORITY_COLORS[final.priority]} />{final.priority < 4 ? `P${final.priority}` : 'Priority'}</>}>
            <PriorityMenu value={final.priority as Priority} onChange={setPriority} />
          </Dropdown>
          {standalone && unified && showWs && placement && (
            <WorkspacePicker
              choices={target.choices}
              value={placement.workspaceId}
              onChange={(ws) => {
                if (ws === placement.workspaceId) return;
                // Teams, tags and people are per workspace: start those over.
                setPlacement({ workspaceId: ws, audience: newTaskAudience(ws) });
                setTeam(undefined);
                setPickedTags([]);
                if (assignee && assignee !== me) setAssignee(undefined);
              }}
            />
          )}
          <Dropdown buttonClass="chip chip-btn" trigger={assigneeMember ? <><Avatar user={assigneeMember} size={14} />{assigneeMember.id === me ? 'Me' : assigneeMember.name}</> : <><UserRound size={13} />Unassigned</>}>
            <AssigneeMenu value={final.assigneeId} teamId={teamId} onChange={setAssignee} task={{ pageId: defaults.pageId ?? null, workspaceId: taskWs }} />
          </Dropdown>
          {standalone && unified && placement && (
            <AudiencePicker workspaceId={placement.workspaceId} value={placement.audience} onChange={(audience) => setPlacement({ ...placement, audience })} />
          )}
          {!elsewhere && (
            <Dropdown buttonClass={`chip chip-btn ${teamObj ? 'chip-active' : ''}`} trigger={teamObj ? <><LabelDot color={teamObj.color} />{teamLabel(teamObj, teams)}</> : <><Users size={13} />Team</>}>
              <TeamMenu value={teamId} onChange={setTeam} />
            </Dropdown>
          )}
          {!elsewhere && (
            <Dropdown
              buttonClass={`chip chip-btn ${pickedTags.length || typedTags.length ? 'chip-active' : ''}`}
              trigger={
                <>
                  <TagIcon size={13} />
                  {[...typedTags.map((t) => t.name), ...pickedTags.map((id) => tags.find((t) => t.id === id)?.name).filter(Boolean)].join(', ') || 'Tags'}
                </>
              }
            >
              <TagMenu value={pickedTags} onChange={setPickedTags} />
            </Dropdown>
          )}
          {parsed.recurrence && (
            <span className="chip chip-active">
              <Repeat size={13} />
              {describeRecurrence(parsed.recurrence)}
            </span>
          )}
          {page && (
            <span className="chip">
              <FileText size={13} /> {page.title || 'Untitled'}
            </span>
          )}
        </div>
        <div className="qa-foot">
          <span className="muted small qa-keys">
            <Kbd>↵</Kbd> add · <Kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} ↵</Kbd> add another
          </span>
          <div className="row gap-6">
            <button type="button" className="btn btn-secondary" onClick={ui.closeQuickAdd}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={!parsed.title.trim()}>
              Add task
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
