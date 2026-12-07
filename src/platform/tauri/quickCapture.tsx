// The quick-capture window (global hotkey ⌥⌘N / Ctrl+Alt+N, or File → Quick
// Capture). A small always-on-top window that adds a task (natural language, as
// in the app's quick add) or a note, then hides itself.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { get, getAccessToken, post, refreshSession, unifiedApi } from '../../api.ts';
import { LAST_TASK_WS_KEY, TASK_WS_FILTER_KEY, newTaskAudience, rememberTaskWorkspace } from '../../store/unified.ts';
import { parseQuickAdd } from '../../../shared/quickadd.ts';
import { describeDue } from '../../lib/format.ts';
import { resolveMember, resolveTags, resolveTeam } from '../../components/TaskRow.tsx';
import type { Member, Tag, Team, Tree, Workspace } from '../../../shared/types.ts';
import { platform } from '../index.ts';
import { SignedOut, describeFailure } from './captureErrors.ts';

type Mode = 'task' | 'note';

let me: string | null = null;

/** The signed-in user's id, restoring the session from the keychain if needed. */
async function session(): Promise<string | null> {
  if (getAccessToken() && me) return me;
  // null = no stored sign-in or it was rejected; a network failure throws.
  me = (await refreshSession())?.user.id ?? null;
  return me;
}

async function workspaceId(): Promise<string | null> {
  const last = platform.kv.get('noteapp.lastWs');
  const list = await get<Workspace[]>('/workspaces');
  return list.find((w) => w.id === last)?.id ?? list[0]?.id ?? null;
}

/**
 * Where a captured task goes (unified workspaces, chunk D), as the app's new-task dialog decides it
 * (newTaskWorkspace): the one workspace the task list is filtered to, else the last one a standalone task went to,
 * else the default workspace. `unified` false on older servers (then the old rule, and no audience is sent).
 */
async function taskWorkspace(): Promise<{ ws: string | null; unified: boolean }> {
  const unified = await unifiedApi
    .health()
    .then((h) => !!h.features?.includes('unified'))
    .catch(() => false);
  if (!unified) return { ws: await workspaceId(), unified };
  const list = (await get<Workspace[]>('/workspaces')).filter((w) => w.role !== 'viewer');
  const mine = (id: string | null | undefined) => (id ? list.find((w) => w.id === id)?.id : undefined);
  let filter: string[] = [];
  try {
    const v = JSON.parse(platform.kv.get(TASK_WS_FILTER_KEY) ?? '[]');
    if (Array.isArray(v)) filter = v.filter((x): x is string => typeof x === 'string' && !!mine(x));
  } catch {
    // ignore a bad stored filter
  }
  const ws =
    (filter.length === 1 ? filter[0] : undefined) ??
    mine(platform.kv.get(LAST_TASK_WS_KEY)) ??
    list.find((w) => w.isDefault)?.id ??
    mine(platform.kv.get('noteapp.lastWs')) ??
    list[0]?.id ??
    null;
  return { ws, unified };
}

/** The audience for a captured standalone task: the last one used in the workspace (a Team only with its id). */
function audienceFor(ws: string, typedTeam: string | null): { audience: 'workspace' | 'team' | 'private'; teamId?: string } {
  const a = newTaskAudience(ws);
  if (a.audience === 'team' && a.teamId) return { audience: 'team', teamId: typedTeam ?? a.teamId };
  return { audience: a.audience === 'team' ? 'private' : a.audience };
}

const hide = () => void invoke('hide_quick_capture').catch(() => getCurrentWindow().hide());

function QuickCapture() {
  const [text, setText] = useState('');
  const [mode, setMode] = useState<Mode>('task');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseQuickAdd(text), [text]);

  useEffect(() => {
    const win = getCurrentWindow();
    const reset = () => {
      setError('');
      setSignedOut(false);
      input.current?.focus();
      input.current?.select();
    };
    reset();
    // Hide when the user clicks elsewhere, like Spotlight, but only after the
    // window actually had focus: a blur that arrives before focus was ever
    // granted (activation refused, slow window manager) would otherwise hide it
    // the moment it appears.
    let hadFocus = false;
    const un = win.onFocusChanged(({ payload }) => {
      if (payload) {
        hadFocus = true;
        reset();
      } else if (hadFocus) {
        hadFocus = false;
        hide();
      }
    });
    return () => void un.then((f) => f());
  }, []);

  const submit = async () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError('');
    try {
      const me = await session();
      if (!me) throw new SignedOut();
      const place = mode === 'task' ? await taskWorkspace() : { ws: await workspaceId(), unified: false };
      const ws = place.ws;
      if (!ws) throw new Error('Create a workspace in the app first.');
      if (mode === 'task') {
        let assigneeId: string | null = null;
        let title = parsed.title;
        if (parsed.assignee) {
          const { members } = await get<{ members: Member[] }>(`/workspaces/${ws}/members`);
          const found = resolveMember(parsed.assignee, members, me);
          if (found) assigneeId = found;
          else title = `${title} @${parsed.assignee}`;
        }
        // +team: an existing team, else the text stays in the title. #tag: existing or created.
        let teamId: string | null = null;
        if (parsed.team) {
          teamId = resolveTeam(parsed.team, await get<Team[]>(`/workspaces/${ws}/teams`)) ?? null;
          if (!teamId) title = `${title} +${parsed.team}`;
        }
        const tagIds = parsed.tags.length ? await resolveTags(parsed.tags, (name) => post<Tag>(`/workspaces/${ws}/tags`, { name })) : [];
        await post(`/workspaces/${ws}/tasks`, {
          id: crypto.randomUUID(),
          title: title.trim() || text.trim(),
          dueDate: parsed.dueDate,
          dueTime: parsed.dueTime,
          priority: parsed.priority ?? 4,
          recurrence: parsed.recurrence,
          assigneeId: assigneeId ?? me,
          teamId,
          tagIds,
          // Unified workspaces: always say who sees it (the last choice in that workspace; only you + assignee by default).
          ...(place.unified ? audienceFor(ws, teamId) : {}),
        });
        if (place.unified) rememberTaskWorkspace(ws);
      } else {
        const tree = await get<Tree>(`/workspaces/${ws}/tree`);
        const section = tree.sections[0];
        if (!section) throw new Error('Create a notebook in the app first.');
        const { id } = await post<{ id: string }>(`/sections/${section.id}/pages`, { title: text.trim(), kind: 'canvas' });
        await emitTo('main', 'open-path', `/w/${ws}/p/${id}`);
      }
      setText('');
      hide();
    } catch (e) {
      setSignedOut(e instanceof SignedOut);
      setError(describeFailure(e));
    } finally {
      setBusy(false);
    }
  };

  const chips = mode === 'task' ? [parsed.dueDate && describeDue(parsed.dueDate), parsed.dueTime, parsed.priority && `P${parsed.priority}`, parsed.recurrence && 'repeats', parsed.assignee && `@${parsed.assignee}`, parsed.team && `+${parsed.team}`, ...parsed.tags.map((t) => `#${t}`)].filter(Boolean) : [];

  return (
    <div
      data-tauri-drag-region
      style={{ height: '100vh', display: 'grid', alignContent: 'center', gap: 8, padding: '14px 16px', background: 'var(--bg-elevated)', color: 'var(--text)', fontFamily: 'var(--font)', boxSizing: 'border-box', border: '1px solid var(--border)', borderRadius: 12 }}
    >
      <input
        ref={input}
        className="input"
        style={{ height: 44, fontSize: 'var(--text-lg)' }}
        value={text}
        readOnly={busy}
        aria-busy={busy}
        placeholder={mode === 'task' ? 'Add a task: “Send invoice tomorrow p1”' : 'New page title'}
        aria-label={mode === 'task' ? 'New task' : 'New page'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (signedOut) {
              // Open the main window, where the sign-in screen is.
              setSignedOut(false);
              setError('');
              hide();
              void invoke('show_main_window');
            } else void submit();
          }
          else if (e.key === 'Escape') hide();
          else if (e.key === 'Tab') {
            e.preventDefault();
            setMode((m) => (m === 'task' ? 'note' : 'task'));
          }
        }}
      />
      <div style={{ display: 'flex', gap: 8, fontSize: 'var(--text-xs)', color: error ? 'var(--danger)' : 'var(--text-3, var(--text-2))' }}>
        {error ? (
          <span role="alert">{error}</span>
        ) : (
          <>
            <span>
              <b>{mode === 'task' ? 'Task' : 'Page'}</b> · ↵ add · Tab {mode === 'task' ? 'page' : 'task'} · Esc close
            </span>
            {chips.map((c) => (
              <span key={String(c)} style={{ padding: '0 6px', borderRadius: 999, background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                {c}
              </span>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

export async function mountQuickCapture() {
  document.documentElement.style.background = 'transparent';
  createRoot(document.getElementById('root')!).render(<QuickCapture />);
}
