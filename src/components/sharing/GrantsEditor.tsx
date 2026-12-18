// Who can open a notebook (unified workspaces): people, Teams and "Everyone in <workspace>", each with
// View, Edit or Manage. A controlled editor over a NotebookGrant[] draft; ShareDialog loads and saves it
// (GET/PUT /notebooks/:id/grants). Copy: "Teams" (decision 4), "Everyone in <workspace>", "Only you".
import { useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Search, Users, X } from 'lucide-react';
import { Avatar } from '../ui.tsx';
import type { GrantRole, Member, NotebookGrant, Team } from '../../../shared/types.ts';
import './grants.css';

export const ROLE_LABEL: Record<GrantRole, string> = { view: 'View', edit: 'Edit', manage: 'Manage' };
const ROLE_HINT: Record<GrantRole, string> = {
  view: 'Can read pages and tasks',
  edit: 'Can write, add pages and sections',
  manage: 'Can also share and delete the notebook',
};
const ROLES: GrantRole[] = ['view', 'edit', 'manage'];

export const grantKey = (g: Pick<NotebookGrant, 'principalKind' | 'principalId'>) => `${g.principalKind}:${g.principalId}`;

export function sameGrants(a: NotebookGrant[], b: NotebookGrant[]) {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((g) => [grantKey(g), g.role]));
  return b.every((g) => m.get(grantKey(g)) === g.role);
}

interface Props {
  grants: NotebookGrant[];
  onChange: (next: NotebookGrant[]) => void;
  members: Member[];
  teams: Team[];
  workspaceId: string;
  workspaceName: string;
  meId: string;
  /** The notebook's creator (labelled "Owner"). */
  createdBy: string;
  disabled?: boolean;
}

type Suggestion = { kind: 'user'; member: Member } | { kind: 'team'; team: Team };

export function GrantsEditor({ grants, onChange, members, teams, workspaceId, workspaceName, meId, createdBy, disabled }: Props) {
  const [q, setQ] = useState('');
  const [newRole, setNewRole] = useState<GrantRole>('edit');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLDivElement>(null);

  const has = useMemo(() => new Set(grants.map(grantKey)), [grants]);
  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const everyone = grants.find((g) => g.principalKind === 'workspace');

  const needle = q.trim().toLowerCase();
  const suggestions = useMemo<Suggestion[]>(() => {
    const ts: Suggestion[] = teams
      .filter((t) => !has.has(`team:${t.id}`) && (!needle || t.name.toLowerCase().includes(needle)))
      .map((team) => ({ kind: 'team', team }));
    const ms: Suggestion[] = members
      .filter((m) => !has.has(`user:${m.id}`) && (!needle || `${m.name} ${m.email}`.toLowerCase().includes(needle)))
      .map((member) => ({ kind: 'user', member }));
    return [...ts, ...ms].slice(0, 8);
  }, [teams, members, has, needle]);

  const cap = (userId: string, role: GrantRole): GrantRole => (memberById.get(userId)?.role === 'viewer' ? 'view' : role);

  const add = (s: Suggestion) => {
    const g: NotebookGrant =
      s.kind === 'user'
        ? { principalKind: 'user', principalId: s.member.id, role: cap(s.member.id, newRole), name: s.member.name }
        : { principalKind: 'team', principalId: s.team.id, role: newRole, name: s.team.name };
    onChange([...grants, g]);
    setQ('');
    setActive(0);
    // Close the list: left open it would push the dialog's buttons down, and the blur that a press on one of them causes would
    // close it (moving the button back up) between mousedown and mouseup, losing the click. Typing or clicking the field reopens it.
    setOpen(false);
    inputRef.current?.focus();
  };
  const setRole = (key: string, role: GrantRole) => onChange(grants.map((g) => (grantKey(g) === key ? { ...g, role } : g)));
  const remove = (key: string) => onChange(grants.filter((g) => grantKey(g) !== key));
  const setEveryone = (role: GrantRole | '') =>
    onChange(
      role
        ? everyone
          ? grants.map((g) => (g.principalKind === 'workspace' ? { ...g, role } : g))
          : [...grants, { principalKind: 'workspace', principalId: workspaceId, role, name: workspaceName }]
        : grants.filter((g) => g.principalKind !== 'workspace'),
    );

  // People first (you, then the owner, then by name), then Teams.
  const rows = grants
    .filter((g) => g.principalKind !== 'workspace')
    .sort((a, b) => {
      const rank = (g: NotebookGrant) => (g.principalKind === 'team' ? 3 : g.principalId === meId ? 0 : g.principalId === createdBy ? 1 : 2);
      return rank(a) - rank(b) || (a.name ?? '').localeCompare(b.name ?? '');
    });
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!addRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('click', away, true);
    return () => document.removeEventListener('click', away, true);
  }, [open]);
  const showList = open && !disabled && (needle.length > 0 || suggestions.length > 0);

  return (
    <div className="grants">
      <div ref={addRef} className="grants-add">
        <div className="grants-search">
          <Search size={15} className="muted" aria-hidden />
          <input
            ref={inputRef}
            className="input"
            placeholder="Add people or Teams"
            aria-label="Add people or Teams"
            role="combobox"
            aria-expanded={showList}
            aria-controls="grants-suggestions"
            aria-autocomplete="list"
            value={q}
            disabled={disabled}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            // Never closes on blur (not delayed, not immediate): focus taken by the page (another dialog closing, an editor
            // autofocusing) must not drop the list under the user's click, and a button pressed elsewhere in the dialog blurs the
            // field on mousedown, so closing then would move the layout before mouseup and lose that click. It closes after a
            // completed outside click (effect above), on Tab, and on Escape.
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setActive((i) => Math.min(i + 1, suggestions.length - 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((i) => Math.max(i - 1, 0)));
              else if (e.key === 'Enter' && suggestions[active]) (e.preventDefault(), add(suggestions[active]));
              else if (e.key === 'Tab') setOpen(false);
              else if (e.key === 'Escape' && q) (e.preventDefault(), e.stopPropagation(), setQ(''));
            }}
          />
        </div>
        <select
          className="input grants-role grants-new-role"
          aria-label="Access for people you add"
          value={newRole}
          disabled={disabled}
          onFocus={() => setOpen(false)}
          onChange={(e) => setNewRole(e.target.value as GrantRole)}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        {showList && (
          <div className="grants-suggestions" id="grants-suggestions" role="listbox" aria-label="People and Teams">
            {suggestions.length === 0 && <div className="grants-empty muted small">No one in {workspaceName} matches “{q.trim()}”.</div>}
            {suggestions.map((s, i) => (
              <button
                key={s.kind === 'user' ? s.member.id : s.team.id}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`grants-suggestion ${i === active ? 'is-active' : ''}`}
                tabIndex={-1}
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => add(s)}
              >
                {s.kind === 'user' ? (
                  <>
                    <Avatar user={s.member} size={26} />
                    <span className="grow truncate">
                      {s.member.name}
                      {s.member.id === meId && ' (you)'}
                      <span className="muted small grants-sub">{s.member.email}</span>
                    </span>
                  </>
                ) : (
                  <>
                    <TeamIcon team={s.team} />
                    <span className="grow truncate">
                      {s.team.name}
                      <span className="muted small grants-sub">Team · {peopleCount(s.team.memberIds.length)}</span>
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <ul className="grants-list" aria-label="Who has access">
        {rows.map((g) => {
          const key = grantKey(g);
          const m = g.principalKind === 'user' ? memberById.get(g.principalId) : undefined;
          const t = g.principalKind === 'team' ? teamById.get(g.principalId) : undefined;
          const name = m?.name ?? t?.name ?? g.name ?? (g.principalKind === 'team' ? 'A deleted Team' : 'A former member');
          const viewer = m?.role === 'viewer';
          const tags = [g.principalId === meId && 'you', g.principalId === createdBy && g.principalKind === 'user' && 'owner'].filter(Boolean).join(', ');
          return (
            <li key={key} className="grants-row" data-kind={g.principalKind} data-principal={g.principalId}>
              {g.principalKind === 'user' ? <Avatar user={m ?? { name, color: '#8a8f98' }} size={30} /> : <TeamIcon team={t} />}
              <div className="grow grants-who">
                <div className="truncate">
                  {name}
                  {tags && <span className="muted"> ({tags})</span>}
                </div>
                <div className="muted small truncate">
                  {g.principalKind === 'team' ? `Team · ${peopleCount(t?.memberIds.length ?? 0)}` : viewer ? 'Viewer in this workspace: can only read' : m?.email}
                </div>
              </div>
              <RoleSelect
                label={`Access for ${name}`}
                value={g.role}
                disabled={disabled}
                only={viewer ? ['view'] : undefined}
                onChange={(r) => (r ? setRole(key, r) : remove(key))}
              />
              <button type="button" className="btn-ghost icon-btn grants-remove" aria-label={`Remove ${name}`} title="Remove" disabled={disabled} onClick={() => remove(key)}>
                <X size={15} />
              </button>
            </li>
          );
        })}
        <li className={`grants-row grants-everyone ${everyone ? 'is-on' : ''}`} data-kind="workspace">
          <span className="grants-icon" aria-hidden>
            <Globe size={16} />
          </span>
          <div className="grow grants-who">
            <div className="truncate">Everyone in {workspaceName}</div>
            <div className="muted small truncate">{everyone ? 'Every member, including people who join later' : 'Not shared with the whole workspace'}</div>
          </div>
          <RoleSelect label={`Access for everyone in ${workspaceName}`} value={everyone?.role ?? ''} disabled={disabled} allowNone onChange={(r) => setEveryone(r)} />
          <span className="grants-remove-spacer" aria-hidden />
        </li>
      </ul>
    </div>
  );
}

function RoleSelect({
  label,
  value,
  onChange,
  disabled,
  allowNone,
  only,
}: {
  label: string;
  value: GrantRole | '';
  onChange: (r: GrantRole | '') => void;
  disabled?: boolean;
  allowNone?: boolean;
  only?: GrantRole[];
}) {
  const roles = only ?? ROLES;
  return (
    <select className="input grants-role" aria-label={label} title={value ? ROLE_HINT[value] : undefined} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as GrantRole | '')}>
      {allowNone && <option value="">No access</option>}
      {roles.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
      {value && !roles.includes(value) && <option value={value}>{ROLE_LABEL[value]}</option>}
    </select>
  );
}

function TeamIcon({ team }: { team?: Pick<Team, 'color'> }) {
  return (
    <span className="grants-icon grants-team-icon" style={{ background: team?.color ?? undefined }} aria-hidden>
      <Users size={15} />
    </span>
  );
}

const peopleCount = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
