// /w/:wsId/requests/:requestId: one request to open a notebook (server/routes/accessRequests.ts). The link in the
// "asks to open" notification and email. Whoever can manage the notebook picks View / Edit / Manage and approves,
// or declines; the requester (and anyone else) sees where it stands. Updates live when someone else decides it.
// Owner: Collaboration & Access.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { KeyRound } from 'lucide-react';
import { ApiError } from '../api.ts';
import { errorToast, loadTree, loadUnifiedTree, toast, useUnified } from '../store.ts';
import { approveRequest, declineRequest, getRequest, withdrawRequest } from '../store/accessRequests.ts';
import { Avatar, Button, Segmented } from '../components/ui.tsx';
import type { AccessRequest, GrantRole } from '../../shared/types.ts';
import '../components/sharing/grants.css';

const ROLE_OPTIONS: { value: GrantRole; label: string }[] = [
  { value: 'view', label: 'View' },
  { value: 'edit', label: 'Edit' },
  { value: 'manage', label: 'Manage' },
];
const ROLE_HELP: Record<GrantRole, string> = {
  view: 'Read pages and see their tasks.',
  edit: 'Write pages, add sections and pages, work on tasks.',
  manage: 'Edit, plus share the notebook and change who has access.',
};
const ROLE_WORD: Record<GrantRole, string> = { view: 'View', edit: 'Edit', manage: 'Manage' };

export function AccessRequestPage() {
  const { requestId, wsId } = useParams() as { requestId: string; wsId: string };
  const navigate = useNavigate();
  const [req, setReq] = useState<AccessRequest | null | 'missing'>(null);
  const [role, setRole] = useState<GrantRole>('view');
  const [busy, setBusy] = useState<'approve' | 'decline' | 'withdraw' | null>(null);

  const load = useCallback(
    (first = false) =>
      getRequest(requestId)
        .then((r) => {
          setReq(r);
          if (first) setRole(r.role ?? 'view');
        })
        .catch((e) => (e instanceof ApiError && e.status === 404 ? setReq('missing') : errorToast(e))),
    [requestId],
  );
  useEffect(() => {
    setReq(null);
    void load(true);
    const on = (e: Event) => (e as CustomEvent<string>).detail === requestId && void load();
    window.addEventListener('noteapp:access-request', on);
    return () => window.removeEventListener('noteapp:access-request', on);
  }, [requestId, load]);

  const act = async (what: 'approve' | 'decline' | 'withdraw') => {
    if (!req || req === 'missing') return;
    setBusy(what);
    try {
      if (what === 'approve') {
        setReq(await approveRequest(req.id, role));
        toast(`${req.requesterName} can now ${ROLE_WORD[role].toLowerCase()} “${req.notebookName}”`);
        void loadTree().catch(() => {});
        if (useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
      } else if (what === 'decline') {
        setReq(await declineRequest(req.id));
        toast(`Declined. ${req.requesterName} will be told.`);
      } else {
        await withdrawRequest(req.id);
        await load();
      }
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 400)) {
        toast(e.message);
        void load();
      } else errorToast(e);
    } finally {
      setBusy(null);
    }
  };

  if (req === null) return <div className="page-loading" />;
  if (req === 'missing')
    return (
      <div className="empty-page">
        <h2>Request not found</h2>
        <p className="muted">It may have been withdrawn, or you can no longer manage that notebook.</p>
        <button className="btn btn-secondary" onClick={() => navigate(`/w/${wsId}/tasks/today`)}>
          Go to Today
        </button>
      </div>
    );

  const when = formatDistanceToNow(new Date(req.createdAt), { addSuffix: true });
  const decided = req.decidedAt ? formatDistanceToNow(new Date(req.decidedAt), { addSuffix: true }) : '';
  return (
    <div className="access-req-page" data-testid="access-request" data-status={req.status}>
      <div className="access-req-card card">
        <div className="access-req-head">
          <span className="nb-access-dot" style={{ background: req.notebookColor ?? '#8a8f98' }} aria-hidden />
          <div className="grow">
            <div className="muted small">
              <KeyRound size={12} aria-hidden /> Access request · {req.workspaceName}
            </div>
            <h1 className="access-req-title">{req.notebookName}</h1>
          </div>
        </div>
        <div className="nb-access-owner">
          <Avatar user={{ name: req.requesterName, color: '#8a8f98' }} size={30} />
          <div className="grow">
            <div>
              {req.mine ? 'You' : req.requesterName}
              {req.requesterEmail && <span className="muted small"> · {req.requesterEmail}</span>}
            </div>
            <div className="muted small">
              asked {when}
              {req.role && req.status === 'pending' ? ` to ${ROLE_WORD[req.role].toLowerCase()}` : ''}
            </div>
          </div>
        </div>
        {req.message && <blockquote className="access-req-message">{req.message}</blockquote>}

        {req.status === 'pending' && req.canDecide && (
          <div className="access-req-decide">
            <span className="small muted">Give {req.requesterName.split(' ')[0]}</span>
            <Segmented label="Role to give" value={role} options={ROLE_OPTIONS} onChange={setRole} />
            <span className="small muted">{ROLE_HELP[role]}</span>
            <div className="access-req-actions">
              <Button variant="primary" loading={busy === 'approve'} disabled={!!busy} onClick={() => void act('approve')}>
                Approve
              </Button>
              <Button variant="secondary" loading={busy === 'decline'} disabled={!!busy} onClick={() => void act('decline')}>
                Decline
              </Button>
            </div>
          </div>
        )}
        {req.status === 'pending' && !req.canDecide && (
          <div className="access-req-outcome">
            <p>Waiting for someone who manages “{req.notebookName}” to decide.</p>
            {req.mine && (
              <Button variant="ghost" size="sm" loading={busy === 'withdraw'} onClick={() => void act('withdraw')}>
                Withdraw request
              </Button>
            )}
          </div>
        )}
        {req.status === 'approved' && (
          <div className="access-req-outcome is-approved" role="status">
            <p>
              Approved{req.decidedByName ? ` by ${req.decidedByName}` : ''} {decided}
              {req.role ? `: ${ROLE_WORD[req.role]}` : ''}.
            </p>
            {req.mine && (
              <Button variant="primary" size="sm" onClick={() => navigate(`/w/${req.workspaceId}/notes?nb=${req.notebookId}`)}>
                Open {req.notebookName}
              </Button>
            )}
          </div>
        )}
        {req.status === 'declined' && (
          <div className="access-req-outcome is-declined" role="status">
            <p>
              Declined{req.decidedByName ? ` by ${req.decidedByName}` : ''} {decided}.
            </p>
          </div>
        )}
        {req.status === 'cancelled' && (
          <div className="access-req-outcome" role="status">
            <p>Withdrawn {decided}.</p>
          </div>
        )}
      </div>
    </div>
  );
}
