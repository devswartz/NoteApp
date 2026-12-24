// Settings: a sectioned page (Linear-style), one section at a time. Desktop shows
// the section nav on the left and the selected section beside it; mobile shows
// the list of sections, then one section per screen.
// The selected section is in the URL (?s=appearance) so it can be linked to;
// without one, desktop opens the first section.
//
// Other areas plug panels in here as components:
//   Notifications → Recurrence & Reminders (NotificationSettingsPanel)
//   Workspaces    → Settings → Workspaces (pages/settings/Workspaces.tsx: members, Teams, tags, notebooks, general)
//
// There is one settings page (unified workspaces): the old per-workspace page (?scope=workspace, ?s=workspace|
// members|teams|tags) redirects into Settings → Workspaces → that workspace.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Bell, BookOpen, Download, Lock, ChevronLeft, ChevronRight, Info, Keyboard, LogOut, Palette, Plug, Printer, User, Building2 } from 'lucide-react';
import { PrintingSettings } from '../components/shell/PrintingSettings.tsx';
import { OpeningSettings } from '../components/shell/OpeningSettings.tsx';
import { get, patch } from '../api.ts';
import { errorToast, signOut, toast, useStore } from '../store.ts';
import { Avatar, Button, Input, useIsMobile } from '../components/ui.tsx';
import { LanguageSettings, hasLanguageChoice } from '../components/shell/LanguageSettings.tsx';
import { AppearanceSettings } from '../components/shell/AppearanceSettings.tsx';
import { NotificationSettingsPanel } from '../components/notifications/index.ts';
import { AppLockSettings, hasAppLock } from '../components/shell/AppLockSettings.tsx';
import { ShortcutList } from '../components/Overlays.tsx';
import { platform, detectPlatform } from '../platform/index.ts';
import { APP_NAME, APP_DESCRIPTION } from '../../shared/config.ts';
import { AvatarColorPicker, ChangePasswordForm } from '../components/AccountSettings.tsx';
import { ExportMyData } from '../components/WorkspaceData.tsx';
import { WorkspacesSettings } from './settings/Workspaces.tsx';
import { oldWorkspaceLink } from './settings/WorkspacesNav.tsx';
import { DeleteAccountCard } from '../components/DeleteAccount.tsx';
import { ConnectedApps } from '../components/ConnectedApps.tsx';
import { ConnectorReconnectNotice } from '../components/ConnectorReconnect.tsx';
import { LockedNotesSettings } from '../components/LockedNotes.tsx';
import { GetTheApps } from '../components/GetTheApps.tsx';
import { ThirdPartyNotices } from '../components/ThirdPartyNotices.tsx';
import { t } from '../i18n/index.ts';


interface SectionDef {
  id: string;
  title: string;
  /** One line under the section title. */
  description?: string;
  icon: ReactNode;
  group: 'Account' | 'App';
  render: () => ReactNode;
  /** Show the section only when this returns true (checked at render, after platform init). */
  when?: () => boolean;
}

const SECTIONS: SectionDef[] = [
  { id: 'profile', title: 'Profile', description: 'How you appear to your team, and how you sign in.', icon: <User size={16} />, group: 'Account', render: () => <ProfileSection /> },
  { id: 'workspaces', title: 'Workspaces', description: 'Every workspace you’re in: people, Teams, tags, notebooks, and which one is your default.', icon: <Building2 size={16} />, group: 'Account', render: () => <WorkspacesSettings /> },
  { id: 'appearance', title: 'Appearance', description: 'How the app looks on this device.', icon: <Palette size={16} />, group: 'Account', render: () => (
      <Card>
        <AppearanceSettings />
        {hasLanguageChoice() && <LanguageSettings />}
      </Card>
    ),
  },
  { id: 'security', title: 'Security', description: 'Locked notes, and locking the app on this device.', icon: <Lock size={16} />, group: 'Account', render: () => (
      <>
        <LockedNotesSettings />
        {hasAppLock() && <Card title="This device"><AppLockSettings /></Card>}
      </>
    ),
  },
  { id: 'notifications', title: 'Notifications', description: 'How and when you hear about due tasks.', icon: <Bell size={16} />, group: 'Account', render: () => (
      <>
        <DeviceNotifications />
        <NotificationSettingsPanel onError={errorToast} onMessage={toast} />
      </>
    ),
  },
  { id: 'connected-apps', title: 'Connected apps', description: 'AI assistants and other apps you’ve allowed to use your notes.', icon: <Plug size={16} />, group: 'Account', render: () => (
      <>
        <ConnectorReconnectNotice />
        <ConnectedApps />
      </>
    ) },
  // The browser only: the desktop and mobile apps are already an app.
  { id: 'apps', title: 'Get the apps', description: 'Notivelo for Mac, Windows, iPhone, iPad and Android.', icon: <Download size={16} />, group: 'App', when: () => platform.kind === 'web', render: () => <GetTheApps /> },
  { id: 'opening', title: 'Opening', description: 'Where the app and your notebooks open, on this device.', icon: <BookOpen size={16} />, group: 'App', render: () => <Card><OpeningSettings /></Card> },
  { id: 'printing', title: 'Printing', description: 'How Print and Export as PDF lay out pages on this device.', icon: <Printer size={16} />, group: 'App', render: () => <Card><PrintingSettings /></Card> },
  { id: 'shortcuts', title: 'Keyboard shortcuts', description: 'Press ? anywhere to see these.', icon: <Keyboard size={16} />, group: 'App', render: () => <Card><ShortcutList columns={false} /></Card> },
  { id: 'about', title: 'About', icon: <Info size={16} />, group: 'App', render: () => <AboutSection /> },
];

/** Settings → Workspaces is linked as ?scope=workspaces (the contract other screens use), not ?s=workspaces. */
const sectionParam = (params: URLSearchParams) => (params.get('scope') === 'workspaces' ? 'workspaces' : params.get('s'));

export function Settings() {
  const [params, setParams] = useSearchParams();
  const isMobile = useIsMobile();
  // Phones have no "Opening" choice: tapping a notebook there always shows its sections.
  const sections = SECTIONS.filter((x) => (!x.when || x.when()) && !(isMobile && x.id === 'opening'));
  const ws = useStore((s) => s.workspaces.find((w) => w.id === s.wsId));
  const requested = sections.find((x) => x.id === sectionParam(params));
  const scroller = useRef<HTMLDivElement>(null);
  // Desktop always shows a section: the requested one, else the first.
  const current = requested ?? (isMobile ? undefined : sections[0]);

  // A new section starts at the top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [current?.id]);

  if (!ws) return null;
  const old = oldWorkspaceLink(params, ws.id);
  if (old) return <Navigate to={old} replace />;
  const groups = ['Account', 'App'] as const;
  const pageTitle = 'Settings';
  // Mobile pushes a history entry per section (Back returns to the list); desktop replaces it.
  const select = (id: string | null) =>
    setParams(id === 'workspaces' ? { scope: 'workspaces' } : id ? { scope: 'personal', s: id } : { scope: 'personal' }, { replace: !isMobile });
  const active = current?.id;
  // One workspace's page (Settings → Workspaces → <ws>) brings its own heading and back link.
  const ownHead = current?.id === 'workspaces' && !!params.get('ws');

  const nav = (
    <nav className="settings-nav" aria-label="Settings sections">
      {groups.map((g) => (
        <div key={g} className="settings-nav-group">
          <div className="settings-nav-heading">{g}</div>
          {sections.filter((x) => x.group === g).map((x) => (
            <button
              key={x.id}
              type="button"
              className={`settings-nav-item ${!isMobile && active === x.id ? 'is-active' : ''}`}
              aria-current={!isMobile && active === x.id ? 'location' : undefined}
              onClick={() => select(x.id)}
            >
              {x.icon}
              <span className="grow">{x.title}</span>
              {isMobile && <ChevronRight size={16} className="muted" />}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );

  if (isMobile && !current)
    return (
      <div className="settings is-list">
        <h1>{pageTitle}</h1>
        {nav}
      </div>
    );

  const section = current!;
  return (
    <div className="settings" ref={scroller}>
      {!isMobile && (
        <aside className="settings-side">
          <div className="settings-side-title">{pageTitle}</div>
          {nav}
        </aside>
      )}
      <section className="settings-content settings-section" key={section.id} id={`settings-${section.id}`} aria-labelledby="settings-title">
        {isMobile && !ownHead && (
          <button type="button" className="settings-back" onClick={() => select(null)}>
            <ChevronLeft size={18} /> {pageTitle}
          </button>
        )}
        {!ownHead && (
          <header className="settings-head">
            <h1 id="settings-title">{section.title}</h1>
            {section.description && <p className="muted">{section.description}</p>}
          </header>
        )}
        {section.render()}
      </section>
    </div>
  );
}

function Card({ title, description, children, tone }: { title?: string; description?: ReactNode; children: ReactNode; tone?: 'danger' }) {
  return (
    <section className={`card ${tone === 'danger' ? 'danger-zone' : ''}`}>
      {title && <h3 className="card-title">{title}</h3>}
      {description && <p className="muted small card-desc">{description}</p>}
      {children}
    </section>
  );
}

function ProfileSection() {
  const user = useStore((s) => s.user!);
  const navigate = useNavigate();
  const [name, setName] = useState(user.name);
  const [saving, setSaving] = useState(false);
  useEffect(() => setName(user.name), [user.name]);
  const dirty = name.trim() !== '' && name !== user.name;
  return (
    <>
      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!dirty) return;
            setSaving(true);
            patch('/me', { name: name.trim() })
              .then((u) => {
                useStore.setState({ user: u as typeof user });
                toast('Profile updated');
              })
              .catch(errorToast)
              .finally(() => setSaving(false));
          }}
        >
          <div className="profile-row">
            <Avatar user={{ name: name || user.name, color: user.color }} size={56} />
            <div className="grow profile-fields">
              <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
              <Input label="Email" value={user.email} readOnly disabled hint="Your sign-in email can’t be changed yet." />
              <div className="field">
                <span className="field-label">Avatar colour</span>
                <AvatarColorPicker />
              </div>
            </div>
          </div>
          <div className="card-footer">
            <Button type="submit" variant="primary" disabled={!dirty} loading={saving}>
              Save changes
            </Button>
          </div>
        </form>
      </Card>
      <Card title="Password" description="Changing it signs you out on every other device.">
        <ChangePasswordForm />
      </Card>
      <Card>
        <div className="setting-row">
          <div className="grow">
            <div className="setting-title">Sign out</div>
            <div className="muted small">Sign out of {APP_NAME} on this device.</div>
          </div>
          <Button icon={<LogOut size={15} />} onClick={() => void signOut().then((out) => out && navigate('/login'))}>
            Sign out
          </Button>
        </div>
      </Card>
      <Card title="Your data">
        <ExportMyData />
      </Card>
      <DeleteAccountCard />
    </>
  );
}

/** Permission for system notifications on this device (the platform adapter); delivery settings are Reminders' panel below. */
function DeviceNotifications() {
  const [notif, setNotif] = useState(platform.notifications.permission());
  return (
    <Card title="This device" description="Reminders appear as system notifications when the app is in the background, and in-app otherwise.">
      <div className="setting-row">
        <div className="grow">
          <div className="setting-title">Task reminders</div>
          <div className="muted small">
            {notif === 'granted'
              ? 'Enabled on this device'
              : notif === 'denied'
                ? 'Blocked in your browser settings — reminders show in-app only'
                : notif === 'unsupported'
                  ? 'Not supported here — reminders show in-app only'
                  : 'Allow notifications to get reminders when the app is in the background'}
          </div>
        </div>
        {notif === 'default' && (
          <Button size="sm" onClick={() => void platform.notifications.request().then(setNotif)}>
            Enable notifications
          </Button>
        )}
      </div>
    </Card>
  );
}

function AboutSection() {
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    get<{ ok: boolean; version?: string }>('/health')
      .then((r) => setServer(r.version ?? 'dev'))
      .catch(() => setServer(t('about.serverUnreachable')));
  }, []);
  return (
    <>
      <Card>
        <div className="about-head">
          <img className="auth-icon" src="/icon.svg" alt="" width={34} height={34} />
          <div>
            <div className="setting-title">{APP_NAME}</div>
            <div className="muted small">{APP_DESCRIPTION}</div>
          </div>
        </div>
        <dl className="about-list">
          <dt>{t('about.appVersion')}</dt>
          <dd>{import.meta.env.VITE_APP_VERSION || 'dev'}</dd>
          <dt>{t('about.serverVersion')}</dt>
          <dd>{server ?? '…'}</dd>
          <dt>{t('about.platform')}</dt>
          <dd>{detectPlatform()}</dd>
          <dt>{t('about.legal')}</dt>
          <dd className="about-links">
            <Link to="/privacy">{t('about.privacy')}</Link> · <Link to="/terms">{t('about.terms')}</Link> · <Link to="/support">{t('about.support')}</Link>
          </dd>
        </dl>
      </Card>
      <Card>
        <ThirdPartyNotices />
      </Card>
    </>
  );
}
