// "Request access" wherever someone meets a notebook they can't open (server/routes/accessRequests.ts):
// the notebook access dialog (owners/admins see other notebooks by name), and a page you can't open (a link, a share).
// The notebook's owner and everyone who can manage it are notified (and emailed if they have email on); the
// requester gets the outcome the same way. Asking twice shows the open request instead of a second one.
// Owner: Collaboration & Access.
import { useEffect, useState } from 'react';
import { Check, KeyRound } from 'lucide-react';
import { ApiError } from '../../api.ts';
import { errorToast, loadTree, loadUnifiedTree, toast, useUnified } from '../../store.ts';
import { detectAccessRequests, loadMyRequests, pendingFor, requestAccess, useAccessRequests, withdrawRequest } from '../../store/accessRequests.ts';
import { Button, Dialog, Segmented } from '../ui.tsx';
import type { AccessRequest, GrantRole } from '../../../shared/types.ts';
import './grants.css';

type Ask = 'any' | GrantRole;
const ASK_OPTIONS: { value: Ask; label: string }[] = [
  { value: 'view', label: 'View' },
  { value: 'edit', label: 'Edit' },
  { value: 'any', label: 'Either' },
];

/** Errors a request can meet, in words for the requester. */
function requestError(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  if (e.status === 404) return 'You can only ask for notebooks in workspaces you belong to.';
  if (e.status === 409) return 'You can already open it.';
  if (e.status === 429) return e.message;
  return null;
}

export function RequestAccessButton({
  notebookId,
  pageId,
  name,
  variant = 'secondary',
}: {
  notebookId?: string;
  pageId?: string;
  /** The notebook's or page's name, for the dialog. */
  name?: string;
  variant?: 'primary' | 'secondary';
}) {
  const supported = useAccessRequests((s) => s.supported);
  const outgoing = useAccessRequests((s) => s.outgoing);
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<AccessRequest | null>(null);
  useEffect(() => {
    void detectAccessRequests().then((yes) => {
      if (yes && !useAccessRequests.getState().loaded) void loadMyRequests().catch(() => {});
    });
  }, []);
  if (!supported) return null;
  const pending = (notebookId && pendingFor(notebookId, outgoing)) || (sent?.status === 'pending' ? outgoing.find((r) => r.id === sent.id) : undefined);
  if (pending)
    return (
      <div className="req-access-pending" data-testid="request-pending">
        <span className="small">
          <Check size={14} aria-hidden /> Access requested. You’ll be told when someone who manages “{pending.notebookName}” decides.
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            void withdrawRequest(pending.id)
              .then(() => {
                setSent(null);
                toast('Request withdrawn');
              })
              .catch(errorToast)
          }
        >
          Withdraw
        </Button>
      </div>
    );
  return (
    <>
      <Button variant={variant} icon={<KeyRound size={15} />} onClick={() => setOpen(true)}>
        Request access
      </Button>
      {open && <RequestAccessDialog target={{ notebookId, pageId }} name={name} onClose={() => setOpen(false)} onSent={setSent} />}
    </>
  );
}

function RequestAccessDialog({
  target,
  name,
  onClose,
  onSent,
}: {
  target: { notebookId?: string; pageId?: string };
  name?: string;
  onClose: () => void;
  onSent: (r: AccessRequest) => void;
}) {
  const [ask, setAsk] = useState<Ask>('edit');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await requestAccess(target, { role: ask === 'any' ? null : ask, message: message.trim() });
      onSent(r);
      toast(r.deduped ? `You already asked for “${r.notebookName}”` : `Request sent to the people who manage “${r.notebookName}”`);
      onClose();
    } catch (e) {
      const msg = requestError(e);
      if (!msg) errorToast(e);
      else setError(msg);
      if (e instanceof ApiError && e.status === 409) {
        void loadTree().catch(() => {});
        if (useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title="Request access"
      description={
        target.notebookId
          ? `Ask the people who manage ${name ? `“${name}”` : 'this notebook'} to share it with you.`
          : `Ask the people who manage the notebook ${name ? `of “${name}” ` : 'this page is in '}to share it with you.`
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void send()}>
            Send request
          </Button>
        </>
      }
    >
      <div className="req-access-form">
        <div className="req-access-field">
          <span className="small muted">Ask to</span>
          <Segmented label="Ask to" value={ask} options={ASK_OPTIONS} onChange={setAsk} size="sm" />
        </div>
        <label className="req-access-field">
          <span className="small muted">Message (optional)</span>
          <textarea className="input" rows={3} maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Why you need it" />
        </label>
        {error && (
          <p className="share-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
