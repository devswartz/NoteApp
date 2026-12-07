// Notebook share dialog. Open it from anywhere with openShareDialog(id); <ShareDialogHost /> is mounted once
// in App.tsx. Owner: Collaboration & Access.
//
// Unified workspaces (servers whose /api/health lists 'unified'): who can open the notebook is a list of grants
// (people, Teams, "Everyone in <workspace>"; View / Edit / Manage), GET/PUT /notebooks/:id/grants, Manage only.
// A new notebook is private to its creator and this dialog opens right after creating it (decision 1), prefilled
// with the last audience used in that workspace (kept per device under LAST_SHARE_KEY).
// Older servers (unified === false, or not known yet): the previous dialog (shared with the workspace, or private
// plus chosen people via /notebooks/:id/shares).
import { useEffect, useMemo, useState } from 'react';
import { Globe, Lock, Search } from 'lucide-react';
import { create } from 'zustand';
import { ApiError, api, get, patch, unifiedApi } from '../../api.ts';
import { errorToast, loadTree, loadUnifiedTree, toast, useStore, useUnified } from '../../store.ts';
import { st } from '../../store/state.ts';
import { platform } from '../../platform/index.ts';
import { Avatar, Button, Dialog, Modal } from '../ui.tsx';
import { GrantsEditor, grantKey, sameGrants } from './GrantsEditor.tsx';
import { NotebookAccessHost } from './NotebookAccess.tsx';
export { openNotebookAccess, type NotebookAccessTarget } from './NotebookAccess.tsx';
import type { Member, NotebookGrant, NotebookGrants, Team, Visibility } from '../../../shared/types.ts';
import './sharing.css';

interface ShareState {
  notebookId: string | null;
  /** Just created: say so, prefill the last audience, "Keep private" instead of Cancel. */
  fresh: boolean;
  /** Name to show before the trees know the notebook (a fresh one). */
  name?: string;
}
const useShare = create<ShareState>(() => ({ notebookId: null, fresh: false }));
export const openShareDialog = (notebookId: string, o: { fresh?: boolean; name?: string } = {}) =>
  useShare.setState({ notebookId, fresh: !!o.fresh, name: o.name });
const close = () => useShare.setState({ notebookId: null, fresh: false, name: undefined });

/** The notebook Share dialog and the admins' notebook access dialog (NotebookAccess.tsx). */
export function ShareDialogHost() {
  const { notebookId, fresh, name } = useShare();
  const unified = useUnified((s) => s.unified);
  return (
    <>
      {notebookId &&
        (unified ? (
          <GrantsShareDialog key={notebookId} notebookId={notebookId} fresh={fresh} fallbackName={name} />
        ) : (
          <LegacyShareDialog key={notebookId} notebookId={notebookId} />
        ))}
      <NotebookAccessHost />
    </>
  );
}

// ───────────── Last audience per workspace (device) ─────────────

/** platform.kv: { [workspaceId]: NotebookGrant[] } — what the user last shared a notebook with (besides themselves). */
export const LAST_SHARE_KEY = 'noteapp.lastNotebookShare';

function lastShares(): Record<string, NotebookGrant[]> {
  try {
    const v = JSON.parse(platform.kv.get(LAST_SHARE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, NotebookGrant[]>) : {};
  } catch {
    return {};
  }
}

function rememberShare(workspaceId: string, grants: NotebookGrant[], meId: string) {
  const all = lastShares();
  all[workspaceId] = grants
    .filter((g) => !(g.principalKind === 'user' && g.principalId === meId))
    .map(({ principalKind, principalId, role, name }) => ({ principalKind, principalId, role, name }));
  platform.kv.set(LAST_SHARE_KEY, JSON.stringify(all));
}

// ───────────── Grants dialog ─────────────

function useNotebookName(notebookId: string, fallback?: string) {
  const local = useStore((s) => s.tree.notebooks.find((n) => n.id === notebookId)?.name);
  const unified = useUnified((s) => {
    for (const w of s.tree?.workspaces ?? []) {
      const n = w.notebooks.find((x) => x.id === notebookId);
      if (n) return n.name;
    }
    return undefined;
  });
  return local ?? unified ?? fallback ?? 'Notebook';
}

/** Members and Teams of a workspace: the store's when it is the open workspace, else fetched. */
async function loadPeople(workspaceId: string): Promise<{ members: Member[]; teams: Team[] }> {
  const s = st();
  const current = s.wsId === workspaceId && s.members.length > 0;
  const [members, teams] = await Promise.all([
    current ? s.members : get<{ members: Member[] }>(`/workspaces/${workspaceId}/members`).then((r) => r.members),
    s.wsId === workspaceId && s.teams.length ? s.teams : unifiedApi.teams(workspaceId).catch(() => [] as Team[]),
  ]);
  return { members, teams };
}

function describe(grants: NotebookGrant[], meId: string, wsName: string): string {
  const people = grants.filter((g) => g.principalKind === 'user' && g.principalId !== meId).length;
  const teams = grants.filter((g) => g.principalKind === 'team').length;
  const everyone = grants.some((g) => g.principalKind === 'workspace');
  const parts = [
    people && `${people} ${people === 1 ? 'person' : 'people'}`,
    teams && `${teams} ${teams === 1 ? 'Team' : 'Teams'}`,
    everyone && `everyone in ${wsName}`,
  ].filter(Boolean) as string[];
  if (!parts.length) return 'only you';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function GrantsShareDialog({ notebookId, fresh, fallbackName }: { notebookId: string; fresh: boolean; fallbackName?: string }) {
  const me = useStore((s) => s.user!);
  const name = useNotebookName(notebookId, fallbackName);
  const [loaded, setLoaded] = useState<{ nb: NotebookGrants; members: Member[]; teams: Team[] } | null>(null);
  const [draft, setDraft] = useState<NotebookGrant[]>([]);
  const [prefilled, setPrefilled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wsName = useStore((s) => s.workspaces.find((w) => w.id === loaded?.nb.workspaceId)?.name) ?? 'the workspace';

  useEffect(() => {
    let alive = true;
    (async () => {
      const nb = await unifiedApi.grants(notebookId);
      const people = await loadPeople(nb.workspaceId);
      if (!alive) return;
      let start = nb.grants;
      if (fresh) {
        // Prefill with the last audience used in this workspace (people and Teams that still exist).
        const userIds = new Set(people.members.map((m) => m.id));
        const teamIds = new Set(people.teams.map((t) => t.id));
        const have = new Set(start.map(grantKey));
        const extra = (lastShares()[nb.workspaceId] ?? []).filter(
          (g) =>
            !have.has(grantKey(g)) &&
            ((g.principalKind === 'user' && userIds.has(g.principalId) && g.principalId !== me.id) ||
              (g.principalKind === 'team' && teamIds.has(g.principalId)) ||
              (g.principalKind === 'workspace' && g.principalId === nb.workspaceId)) &&
            ['view', 'edit', 'manage'].includes(g.role),
        );
        if (extra.length) {
          start = [...start, ...extra];
          setPrefilled(true);
        }
      }
      setLoaded({ nb, ...people });
      setDraft(start);
    })().catch((e) => {
      if (!alive) return;
      errorToast(e);
      close();
    });
    return () => {
      alive = false;
    };
  }, [notebookId, fresh, me.id]);

  const changed = useMemo(() => !!loaded && !sameGrants(loaded.nb.grants, draft), [loaded, draft]);

  const save = async () => {
    if (!loaded) return;
    if (!changed) return close();
    setBusy(true);
    setError(null);
    try {
      const r = await unifiedApi.putGrants(notebookId, draft);
      rememberShare(r.workspaceId, r.grants, me.id);
      toast(`${name} is open to ${describe(r.grants, me.id, wsName)}`);
      close();
      if (st().wsId === r.workspaceId) void loadTree().catch(() => {});
      if (useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) setError(e.message);
      else errorToast(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title={`Share “${name}”`}
      size="md"
      description={
        fresh ? (
          <>
            <Lock size={12} aria-hidden /> New notebooks are private to you. Share it now, or later from the notebook’s menu.
          </>
        ) : loaded ? (
          <>In {wsName}. Only the people, Teams and everyone listed here can open it.</>
        ) : undefined
      }
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {fresh ? 'Keep private' : 'Cancel'}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={!loaded} loading={busy}>
            {changed ? (fresh ? 'Share' : 'Save') : 'Done'}
          </Button>
        </>
      }
    >
      <div className="share-grants">
        {!loaded ? (
          <p className="muted small">Loading…</p>
        ) : (
          <>
            {prefilled && <p className="muted small share-prefill">Suggested from the last notebook you shared in {wsName}. Remove anyone you don’t want.</p>}
            <GrantsEditor
              grants={draft}
              onChange={(g) => {
                setDraft(g);
                setError(null);
              }}
              members={loaded.members}
              teams={loaded.teams}
              workspaceId={loaded.nb.workspaceId}
              workspaceName={wsName}
              meId={me.id}
              createdBy={loaded.nb.createdBy}
              disabled={busy}
            />
            {error && (
              <p className="share-error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

// ───────────── Older servers ─────────────

function LegacyShareDialog({ notebookId }: { notebookId: string }) {
  const me = useStore((s) => s.user!);
  const nb = useStore((s) => s.tree.notebooks.find((n) => n.id === notebookId));
  const members = useStore((s) => s.members);
  const [visibility, setVisibility] = useState<Visibility>(nb?.visibility ?? 'shared');
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [initial, setInitial] = useState<{ visibility: Visibility; userIds: string[] } | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<{ visibility: Visibility; userIds: string[] }>(`/notebooks/${notebookId}/shares`)
      .then((r) => {
        setInitial(r);
        setVisibility(r.visibility);
        setPicked(new Set(r.userIds));
      })
      .catch((e) => {
        errorToast(e);
        close();
      });
  }, [notebookId]);

  const isCreator = nb?.createdBy === me.id;
  const others = useMemo(
    () =>
      members
        .filter((m) => m.id !== nb?.createdBy)
        .filter((m) => !q || `${m.name} ${m.email}`.toLowerCase().includes(q.toLowerCase())),
    [members, nb?.createdBy, q],
  );
  if (!nb) return null;
  const creator = members.find((m) => m.id === nb.createdBy);

  const save = async () => {
    if (!picked || !initial) return;
    setBusy(true);
    try {
      let removed = 0;
      if (visibility !== initial.visibility) removed = (await patch<{ removedPageShares?: number }>(`/notebooks/${nb.id}`, { visibility })).removedPageShares ?? 0;
      const ids = [...picked].sort();
      if (visibility === 'private' && ids.join() !== [...initial.userIds].sort().join())
        await api(`/notebooks/${nb.id}/shares`, { method: 'PUT', json: { userIds: ids } });
      await loadTree();
      toast(
        visibility === 'shared'
          ? `${nb.name} is shared with everyone in the workspace`
          : ids.length
            ? `${nb.name} is shared with ${ids.length} ${ids.length === 1 ? 'person' : 'people'}`
            : `${nb.name} is private to you`,
      );
      // Single pages others had shared from it stop being shared (#98).
      if (removed) toast(`${removed} page ${removed === 1 ? 'share' : 'shares'} by other people ended, now that ${nb.name} is private`);
      close();
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <Modal open onClose={close} label={`Share ${nb.name}`} className="share-dialog">
      <h2>Share “{nb.name}”</h2>
      <p className="muted small">
        Created by {creator ? (creator.id === me.id ? 'you' : creator.name) : 'a former member'}.
        {!isCreator && ' Only the creator can change who can see it.'}
      </p>
      <div className="visibility-choice" role="radiogroup" aria-label="Who can see this notebook">
        <label className={visibility === 'shared' ? 'is-active' : ''}>
          <input type="radio" name="vis" checked={visibility === 'shared'} disabled={!isCreator} onChange={() => setVisibility('shared')} />
          <Globe size={16} />
          <span>
            <strong>Everyone in the workspace</strong>
            <div className="muted small">Members can edit; viewers can read.</div>
          </span>
        </label>
        <label className={visibility === 'private' ? 'is-active' : ''}>
          <input type="radio" name="vis" checked={visibility === 'private'} disabled={!isCreator} onChange={() => setVisibility('private')} />
          <Lock size={16} />
          <span>
            <strong>Private</strong>
            <div className="muted small">Only {isCreator ? 'you' : 'its creator'} and the people you pick below.</div>
          </span>
        </label>
      </div>

      {visibility === 'private' && picked && (
        <>
          {members.length > 6 && (
            <div className="row gap-8" style={{ marginTop: 12 }}>
              <Search size={15} className="muted" />
              <input className="input" placeholder="Find people" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          )}
          <div className="share-list">
            {others.length === 0 && <p className="muted small">No one else is in this workspace yet. Invite people from Settings.</p>}
            {others.map((m) => (
              <label key={m.id} className="share-row">
                <input type="checkbox" checked={picked.has(m.id)} disabled={!isCreator} onChange={() => toggle(m.id)} />
                <Avatar user={m} size={28} />
                <div className="grow">
                  <div>{m.name}</div>
                  <div className="muted small">{m.email}</div>
                </div>
                <span className="chip" title={m.role === 'viewer' ? 'Viewers can read but not edit' : undefined}>
                  {m.role === 'viewer' ? 'can view' : 'can edit'}
                </span>
              </label>
            ))}
          </div>
        </>
      )}

      <div className="row gap-8" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
        <button className="btn btn-secondary" onClick={close}>
          {isCreator ? 'Cancel' : 'Close'}
        </button>
        {isCreator && (
          <button className="btn btn-primary" disabled={busy || !picked} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
    </Modal>
  );
}
