// Workspace members: invite by email with a role, change roles, remove people,
// and manage pending invites (copy link, resend, revoke). Owner: Collaboration & Access.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Copy, LogOut, Mail, RotateCw, Trash2, UserMinus, UsersRound, X } from 'lucide-react';
import { ApiError, del, patch, post, REAUTH_RESUME_KEY, unifiedApi } from '../../api.ts';
import { errorToast, toast, useStore, useUnified } from '../../store.ts';
import { Avatar, Dropdown, MenuItem, MenuLabel } from '../ui.tsx';
import { confirmDialog, promptDialog } from '../shell/dialogs.tsx';
import { leaveWorkspace, newWorkspace } from '../../pages/settings/WorkspacesNav.tsx';
import { loadMembers } from '../../store/workspace.ts';
import type { GrantRole, Role } from '../../../shared/types.ts';
import { t } from '../../i18n/index.ts';
import './sharing.css';

export const ROLE_HELP: Record<Role, string> = {
  owner: 'Full control, including deleting the workspace',
  admin: 'Manage members and all content',
  member: 'Create and edit pages and tasks',
  viewer: 'Read-only access to shared notebooks',
};

interface InviteResult {
  status: 'added' | 'invited';
  emailed: boolean;
  inviteUrl?: string;
}

/**
 * Errors of membership changes (docs/design/core-org-authority.md: 409 with a code and a sentence, 412 "changed by
 * someone else", 503 "unavailable, try again"): the server's sentence, and after a conflict a fresh list.
 */
function changeFailed(e: unknown) {
  if (e instanceof ApiError && e.code === 'reauth_required' && e.message.startsWith('Signing you in again')) return; // the page is leaving
  errorToast(e);
  if (e instanceof ApiError && (e.status === 409 || e.status === 412 || e.status === 404)) void loadMembers().catch(() => {});
}

/** A member route's id: the user id, or `sub:<sub>` for someone known only to the identity core (no Notivelo account yet). */
const memberKey = (m: { id: string | null; sub?: string | null }) => m.id ?? `sub:${m.sub ?? ''}`;

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Link copied');
  } catch {
    void promptDialog({ title: 'Copy this link', initial: text, confirmLabel: 'Done' }); // (the browser refused the clipboard)
  }
}

export function MembersPanel() {
  const user = useStore((s) => s.user!);
  const ws = useStore((s) => s.workspaces.find((w) => w.id === s.wsId));
  const members = useStore((s) => s.members);
  const invites = useStore((s) => s.invites);
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [busy, setBusy] = useState(false);
  const [lastLink, setLastLink] = useState<{ email: string; url: string } | null>(null);
  // Unified workspaces: Teams to join and notebooks to give on joining (only ones the inviter manages).
  const unified = useUnified((s) => s.unified) === true;
  const teams = useStore((s) => s.teams);
  const tree = useUnified((s) => s.tree);
  const manageable = tree?.workspaces.find((w) => w.id === ws?.id)?.notebooks.filter((n) => n.myRole === 'manage') ?? [];
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [give, setGive] = useState<{ id: string; role: GrantRole }[]>([]);
  const meta = useStore((s) => s.membersMeta);
  // Back from a re-authorisation at the core (401 reauth_required): say so once.
  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(REAUTH_RESUME_KEY)) {
        window.sessionStorage.removeItem(REAUTH_RESUME_KEY);
        toast(t('members.reauthDone'));
      }
    } catch {
      /* no sessionStorage */
    }
  }, []);
  if (!ws) return null;
  const isAdmin = ws.role === 'owner' || ws.role === 'admin';
  const isOwner = ws.role === 'owner';
  // Core authority (Q7): only owners make, unmake or remove admins and owners; the core decides the same way.
  const coreRules = meta.coreWrites;
  // Only with core writes: a mapped personal workspace can have extra members while Notivelo governs (local/shadow).
  const personal = coreRules && (meta.kind ?? ws.kind) === 'personal';
  const canChange = (r: Role) => (coreRules ? isOwner || (r !== 'admin' && r !== 'owner') : r !== 'owner' || isOwner);
  const nameOf = (id?: string | null) => members.find((m) => m.id === id)?.name;

  const reportInvite = (to: string, r: InviteResult) => {
    if (r.status === 'added') toast(`${to} added to ${ws.name}${r.emailed ? ' — we emailed them' : ''}`);
    else if (r.emailed) toast(`Invite emailed to ${to}. You can also copy the link below and send it yourself.`);
    else toast(`Invite created for ${to}. The email couldn’t be sent, so copy the link below and send it yourself.`);
    // Always offer the link: email can land in spam or never arrive. It's shown once (only its hash is stored);
    // Resend makes a new one.
    setLastLink(r.inviteUrl ? { email: to, url: r.inviteUrl } : null);
  };

  return (
    <section className="card">
      <h2>Members</h2>
      {isAdmin && personal && (
        <div className="row gap-8 wrap">
          <p className="muted small grow">{t('members.personalNote')}</p>
          <button type="button" className="btn btn-secondary" onClick={() => void newWorkspace(navigate)}>
            <UsersRound size={15} /> {t('members.createTeamWorkspace')}
          </button>
        </div>
      )}
      {isAdmin && !personal && (
        <form
          className="row gap-8 wrap invite-form"
          onSubmit={(e) => {
            e.preventDefault();
            const to = email.trim().toLowerCase();
            setBusy(true);
            const sent = unified
              ? unifiedApi.invite(ws.id, { email: to, role, ...(teamIds.length ? { teamIds } : {}), ...(give.length ? { notebooks: give } : {}) })
              : post<InviteResult>(`/workspaces/${ws.id}/members`, { email: to, role });
            sent
              .then((r) => {
                reportInvite(to, r);
                setEmail('');
                setTeamIds([]);
                setGive([]);
              })
              .catch(changeFailed)
              .finally(() => setBusy(false));
          }}
        >
          <div className="input-wrap has-icon" style={{ flex: '1 1 220px' }}>
            <span className="input-icon">
              <Mail size={15} />
            </span>
            <input
              className="input"
              type="email"
              required
              placeholder="teammate@company.com"
              aria-label="Email to invite"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <select className="input" aria-label="Role" title={ROLE_HELP[role]} value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="member">Member</option>
            <option value="viewer">Viewer</option>
            {(!coreRules || isOwner) && <option value="admin">Admin</option>}
            {isOwner && !coreRules && <option value="owner">Owner</option>}
          </select>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Inviting…' : 'Invite'}
          </button>
          {unified && (teams.length > 0 || manageable.length > 0) && (
            <div className="row gap-8 wrap invite-extras">
              {teams.length > 0 && (
                <Dropdown buttonClass="btn btn-secondary btn-sm" trigger={<><UsersRound size={14} /> {teamIds.length ? `Teams (${teamIds.length})` : 'Add to Teams'}</>} title="Add to Teams">
                  <div className="menu" role="menu">
                    <MenuLabel>Add to Teams</MenuLabel>
                    {teams.map((t) => {
                      const on = teamIds.includes(t.id);
                      return (
                        <MenuItem key={t.id} keepOpen checked={on} onSelect={() => setTeamIds(on ? teamIds.filter((x) => x !== t.id) : [...teamIds, t.id])}>
                          {t.name}
                        </MenuItem>
                      );
                    })}
                  </div>
                </Dropdown>
              )}
              {manageable.length > 0 && (
                <Dropdown buttonClass="btn btn-secondary btn-sm" trigger={<><BookOpen size={14} /> {give.length ? `Notebooks (${give.length})` : 'Give notebooks'}</>} title="Give notebooks">
                  <div className="menu" role="menu">
                    <MenuLabel>Notebooks you manage</MenuLabel>
                    {manageable.map((n) => {
                      const on = give.some((g) => g.id === n.id);
                      return (
                        <MenuItem key={n.id} keepOpen checked={on} onSelect={() => setGive(on ? give.filter((g) => g.id !== n.id) : [...give, { id: n.id, role: 'edit' }])}>
                          {n.name}
                        </MenuItem>
                      );
                    })}
                  </div>
                </Dropdown>
              )}
            </div>
          )}
          {unified && (teamIds.length > 0 || give.length > 0) && (
            <div className="invite-gives">
              {teamIds.map((id) => {
                const t = teams.find((x) => x.id === id);
                return (
                  <span key={id} className="chip invite-give">
                    <UsersRound size={12} /> {t?.name ?? 'Team'}
                    <button type="button" className="invite-give-x" aria-label={`Don’t add to ${t?.name ?? 'team'}`} onClick={() => setTeamIds(teamIds.filter((x) => x !== id))}>
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
              {give.map((g) => {
                const n = manageable.find((x) => x.id === g.id);
                return (
                  <span key={g.id} className="chip invite-give">
                    <BookOpen size={12} /> {n?.name ?? 'Notebook'}
                    <select
                      className="invite-give-role"
                      aria-label={`Access to ${n?.name ?? 'notebook'}`}
                      value={g.role}
                      onChange={(e) => setGive(give.map((x) => (x.id === g.id ? { ...x, role: e.target.value as GrantRole } : x)))}
                    >
                      <option value="view">View</option>
                      <option value="edit">Edit</option>
                      <option value="manage">Manage</option>
                    </select>
                    <button type="button" className="invite-give-x" aria-label={`Don’t give ${n?.name ?? 'notebook'}`} onClick={() => setGive(give.filter((x) => x.id !== g.id))}>
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </form>
      )}
      {isAdmin && !personal && <p className="muted small">{ROLE_HELP[role]}.</p>}
      {isAdmin && meta.invitesUnavailable && <p className="muted small">{t('members.invitesUnavailable')}</p>}
      {lastLink && (
        <div className="invite-link">
          <span className="muted small">Invite link for {lastLink.email}:</span>
          <code title={lastLink.url}>{lastLink.url}</code>
          <button className="btn btn-secondary btn-sm" onClick={() => void copy(lastLink.url)}>
            <Copy size={14} /> Copy link
          </button>
        </div>
      )}

      <div className="member-list">
        {members.map((m) => (
          <div key={memberKey(m)} className="member-row">
            <Avatar user={m} size={32} />
            <div className="grow">
              <div>
                {m.name} {m.id === user.id && <span className="muted">(you)</span>}
              </div>
              <div className="muted small">{m.email ?? (m.id ? '' : t('members.notJoinedYet'))}</div>
            </div>
            {isAdmin && m.id !== user.id && canChange(m.role) ? (
              <select
                className="input input-sm"
                aria-label={`Role for ${m.name}`}
                value={m.role}
                onChange={(e) => patch(`/workspaces/${ws.id}/members/${memberKey(m)}`, { role: e.target.value }).catch(changeFailed)}
              >
                <option value="owner" disabled={!isOwner}>
                  Owner
                </option>
                <option value="admin" disabled={coreRules && !isOwner}>
                  Admin
                </option>
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
              </select>
            ) : (
              <span className="chip" title={ROLE_HELP[m.role]}>
                {m.role}
              </span>
            )}
            {((isAdmin && m.id !== user.id && canChange(m.role)) || (m.id === user.id && !personal)) && (
              <button
                className="btn-ghost icon-btn"
                title={m.id === user.id ? 'Leave workspace' : 'Remove member'}
                aria-label={m.id === user.id ? 'Leave workspace' : `Remove ${m.name}`}
                onClick={async () => {
                  if (m.id === user.id) return void leaveWorkspace(ws, user.id, navigate);
                  const ok = await confirmDialog({
                    title: `Remove ${m.name}?`,
                    message: 'Their open tasks will become unassigned.',
                    confirmLabel: 'Remove',
                    danger: true,
                  });
                  if (!ok) return;
                  void del(`/workspaces/${ws.id}/members/${memberKey(m)}`).catch(changeFailed);
                }}
              >
                {m.id === user.id ? <LogOut size={16} /> : <UserMinus size={16} />}
              </button>
            )}
          </div>
        ))}

        {invites.map((i) => {
          const expired = !!i.expiresAt && i.expiresAt < new Date().toISOString();
          const by = nameOf(i.invitedBy);
          return (
            <div key={i.email} className={`member-row ${expired ? 'is-expired' : ''}`}>
              <Avatar user={null} size={32} />
              <div className="grow">
                <div>{i.email}</div>
                <div className="muted small">
                  {expired ? 'Invite expired' : 'Invited'}
                  {by ? ` by ${by}` : ''}
                  {i.expiresAt && !expired ? ` · link valid until ${new Date(i.expiresAt).toLocaleDateString()}` : ''}
                </div>
              </div>
              <span className="chip">{i.role}</span>
              <button
                className="btn-ghost icon-btn"
                title="Resend invite (new link)"
                aria-label={`Resend invite to ${i.email}`}
                onClick={() =>
                  post<InviteResult>(`/workspaces/${ws.id}/invites/${encodeURIComponent(i.email)}/resend`)
                    .then((r) => reportInvite(i.email, r))
                    .catch(changeFailed)
                }
              >
                <RotateCw size={16} />
              </button>
              <button
                className="btn-ghost icon-btn"
                title="Revoke invite"
                aria-label={`Revoke invite to ${i.email}`}
                onClick={() => del(`/workspaces/${ws.id}/invites/${encodeURIComponent(i.email)}`).catch(changeFailed)}
              >
                <Trash2 size={16} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
