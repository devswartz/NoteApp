// A notebook an owner/admin can see the name of but not open (GET /tree `otherNotebooks`, decision 3): its name and
// owner, "Request access" (RequestAccess.tsx: its managers approve or decline), and Take over when nobody in the
// workspace can manage it any more (POST /notebooks/:id/take-over; 409 has_manager otherwise).
// Open with openNotebookAccess(nb); the host is rendered by ShareDialogHost (mounted once in App.tsx).
// Owner: Collaboration & Access.
import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { create } from 'zustand';
import { ApiError, get, unifiedApi } from '../../api.ts';
import { errorToast, loadTree, loadUnifiedTree, toast, useStore, useUnified } from '../../store.ts';
import { st } from '../../store/state.ts';
import { Avatar, Button, Dialog } from '../ui.tsx';
import type { Member, NotebookGrant, OtherNotebook } from '../../../shared/types.ts';
import { RequestAccessButton } from './RequestAccess.tsx';
import './grants.css';

export type NotebookAccessTarget = OtherNotebook & { workspaceId: string };

const useAccess = create<{ nb: NotebookAccessTarget | null }>(() => ({ nb: null }));
export const openNotebookAccess = (nb: NotebookAccessTarget) => useAccess.setState({ nb });
const close = () => useAccess.setState({ nb: null });

export function NotebookAccessHost() {
  const nb = useAccess((s) => s.nb);
  return nb ? <NotebookAccess key={nb.id} nb={nb} /> : null;
}

/** Same rule as the server's `orphaned`: no "everyone" grant and no non-viewer member with a personal Manage grant. */
export function nobodyManages(grants: NotebookGrant[], members: Member[]): boolean {
  if (grants.some((g) => g.principalKind === 'workspace')) return false;
  const roles = new Map(members.map((m) => [m.id, m.role]));
  return !grants.some((g) => g.principalKind === 'user' && g.role === 'manage' && roles.has(g.principalId) && roles.get(g.principalId) !== 'viewer');
}

function NotebookAccess({ nb }: { nb: NotebookAccessTarget }) {
  const wsName = useStore((s) => s.workspaces.find((w) => w.id === nb.workspaceId)?.name) ?? 'this workspace';
  const [orphan, setOrphan] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const owner = nb.createdByName ?? 'a former member';
  const ownerFirst = nb.createdByName?.split(' ')[0] ?? 'its owner';

  useEffect(() => {
    let alive = true;
    Promise.all([
      unifiedApi.adminNotebooks(nb.workspaceId),
      st().wsId === nb.workspaceId && st().members.length ? st().members : get<{ members: Member[] }>(`/workspaces/${nb.workspaceId}/members`).then((r) => r.members),
    ])
      .then(([{ notebooks }, members]) => {
        if (!alive) return;
        const row = notebooks.find((n) => n.id === nb.id);
        setOrphan(row ? nobodyManages(row.grants, members) : false);
      })
      .catch(() => alive && setOrphan(false));
    return () => {
      alive = false;
    };
  }, [nb.id, nb.workspaceId]);

  const takeOver = async () => {
    setBusy(true);
    setError(null);
    try {
      await unifiedApi.takeOver(nb.id);
      toast(`You can now manage ${nb.name}`);
      close();
      if (st().wsId === nb.workspaceId) void loadTree().catch(() => {});
      if (useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setError(`Someone can still manage it. Ask ${ownerFirst} to share it with you.`);
        setOrphan(false);
      } else if (e instanceof ApiError && e.status === 400) setError(e.message);
      else errorToast(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title={nb.name}
      size="sm"
      footer={
        <Button variant="primary" onClick={close}>
          OK
        </Button>
      }
    >
      <div className="nb-access" data-testid="notebook-access">
        <div className="nb-access-head muted small">
          <span className="nb-access-dot" style={{ background: nb.color }} aria-hidden />
          <span>
            <Lock size={12} aria-hidden /> Notebook in {wsName} · not shared with you
          </span>
        </div>
        <div className="nb-access-owner">
          <Avatar user={{ name: owner, color: '#8a8f98' }} size={30} />
          <div className="grow">
            <div className="muted small">Owner</div>
            <div>{owner}</div>
          </div>
        </div>
        <p className="nb-access-note">
          As an owner or admin of {wsName} you see that this notebook exists, not what is in it. Ask {nb.createdByName ?? 'whoever manages it'} to
          share it with you.
        </p>
        {orphan === false && (
          <div className="nb-access-request">
            <RequestAccessButton notebookId={nb.id} name={nb.name} />
          </div>
        )}
        {orphan && (
          <div className="nb-access-takeover">
            <span className="small">Nobody in {wsName} can manage this notebook any more. You can take it over: you get Manage and can share it again.</span>
            <div>
              <Button variant="secondary" loading={busy} onClick={() => void takeOver()}>
                Take over
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p className="share-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
