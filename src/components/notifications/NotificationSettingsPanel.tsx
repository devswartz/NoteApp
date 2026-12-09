// Settings → Notifications: push on this device, email on/off, default
// reminder time, time zone, daily digest. Self-contained:
//
//   <NotificationSettingsPanel />            (a <section className="card"> in Settings)
//
// useAutoTimeZone() stores the browser's time zone the first time a user
// still has the default (UTC), so due times are interpreted locally.
import { useEffect, useState } from 'react';
import { Bell, Mail, Clock, Globe, Send, Moon, CalendarDays, History, MessageSquareQuote, AtSign, BellRing, BookOpen } from 'lucide-react';
import { notificationsApi, type PushInfo } from './api.ts';
import { currentPush, pushSupported, subscribePush, unsubscribePush } from './push.ts';
import { allTimeZones, browserTimeZone } from './timezones.ts';
import { platform } from '../../platform/index.ts';
import { useStore } from '../../store.ts';
import { apiUrl } from '../../api.ts';
import type { NotificationSettings, QuietHours } from '../../../shared/types.ts';
import { t } from '../../i18n/index.ts';
import { loadFollow, refreshCatchUpCount, setFollowLevel, useCatchUp, type FollowLevel } from '../sharing/catchup.ts';
import './notifications.css';

const AUTO_TZ_KEY = 'noteapp.tzAutoSet';

/** Call once after sign-in (e.g. in AppShell). */
export function useAutoTimeZone(enabled = true) {
  useEffect(() => {
    if (!enabled || platform.kv.get(AUTO_TZ_KEY)) return;
    const tz = browserTimeZone();
    notificationsApi
      .settings()
      .then((s) => (s.timeZone === 'UTC' && tz !== 'UTC' ? notificationsApi.updateSettings({ timeZone: tz }) : s))
      .then(() => platform.kv.set(AUTO_TZ_KEY, '1'))
      .catch(() => {});
  }, [enabled]);
}

export function NotificationSettingsPanel({ onError, onMessage }: { onError?: (e: unknown) => void; onMessage?: (m: string) => void }) {
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [info, setInfo] = useState<PushInfo | null>(null);
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => (onError ? onError(e) : console.error(e));
  const say = (m: string) => onMessage?.(m);

  useEffect(() => {
    notificationsApi.settings().then(setS).catch(fail);
    notificationsApi.pushInfo().then(setInfo).catch(fail);
    currentPush()
      .then((sub) => setPushOn(!!sub))
      .catch(() => setPushOn(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (p: Partial<NotificationSettings>) => {
    if (!s) return;
    const prev = s;
    setS({ ...s, ...p });
    try {
      setS(await notificationsApi.updateSettings(p));
    } catch (e) {
      setS(prev);
      fail(e);
    }
  };

  const togglePush = async () => {
    if (!info?.publicKey) return;
    setBusy(true);
    try {
      if (pushOn) {
        const endpoint = await unsubscribePush();
        if (endpoint) await notificationsApi.unsubscribe(endpoint);
        setPushOn(false);
        say('Push turned off on this device');
      } else {
        const sub = await subscribePush(info.publicKey);
        if (!sub) {
          say('Notifications are blocked — allow them in your browser settings');
          return;
        }
        await notificationsApi.subscribe(sub);
        setPushOn(true);
        say('Push enabled on this device');
      }
      setInfo(await notificationsApi.pushInfo());
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    try {
      const r = await notificationsApi.test();
      say(r.sent ? `Test sent to ${r.sent} destination${r.sent === 1 ? '' : 's'}` : 'Nothing to send to — enable push or email first');
    } catch (e) {
      fail(e);
    }
  };

  if (!s) return <section className="card ns">Loading notification settings…</section>;
  const browserTz = browserTimeZone();
  const pushHint = !info?.publicKey
    ? 'Push isn’t set up on this server'
    : !pushSupported()
      ? 'Not supported on this device'
      : pushOn
        ? `On for this device${info.devices > 1 ? ` · ${info.devices} devices in total` : ''}`
        : info.devices
          ? `Off here · on for ${info.devices} other device${info.devices === 1 ? '' : 's'}`
          : 'Get reminders even when the app is closed';

  return (
    <section className="card ns">
      <h2>Notifications</h2>

      <div className="ns-row">
        <Bell size={16} />
        <div className="ns-text">
          <div>Push notifications</div>
          <div className="muted small">{pushHint}</div>
        </div>
        <Toggle label="Push on this device" checked={!!pushOn} disabled={busy || !info?.publicKey || !pushSupported() || pushOn === null} onChange={() => void togglePush()} />
      </div>

      <div className="ns-row">
        <Mail size={16} />
        <div className="ns-text">
          <div>Email reminders</div>
          <div className="muted small">{info && !info.emailAvailable ? 'Email isn’t set up on this server' : 'Reminders and the daily digest by email'}</div>
        </div>
        <Toggle label="Email reminders" checked={s.emailEnabled} onChange={(v) => void save({ emailEnabled: v })} />
      </div>

      <div className="ns-row">
        <Clock size={16} />
        <div className="ns-text">
          <div>Default reminder time</div>
          <div className="muted small">For tasks with a date but no time</div>
        </div>
        <input type="time" className="input input-sm" aria-label="Default reminder time" value={s.defaultReminderTime} onChange={(e) => e.target.value && void save({ defaultReminderTime: e.target.value })} />
      </div>

      <div className="ns-row">
        <Globe size={16} />
        <div className="ns-text">
          <div>Time zone</div>
          <div className="muted small">
            Due dates and reminders use this zone
            {s.timeZone !== browserTz && (
              <>
                {' · '}
                <button type="button" className="link-btn" onClick={() => void save({ timeZone: browserTz })}>
                  Use {browserTz}
                </button>
              </>
            )}
          </div>
        </div>
        <select className="input input-sm ns-tz" aria-label="Time zone" value={s.timeZone} onChange={(e) => void save({ timeZone: e.target.value })}>
          {allTimeZones().map((tz) => (
            <option key={tz} value={tz}>
              {tz.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </div>

      <div className="ns-row">
        <Mail size={16} />
        <div className="ns-text">
          <div>Daily digest</div>
          <div className="muted small">An email with today’s and overdue tasks</div>
        </div>
        {s.digestEnabled && (
          <input type="time" className="input input-sm" aria-label="Digest time" value={s.digestTime} onChange={(e) => e.target.value && void save({ digestTime: e.target.value })} />
        )}
        <Toggle label="Daily digest" checked={s.digestEnabled} disabled={!s.emailEnabled} onChange={(v) => void save({ digestEnabled: v })} />
      </div>

      <CatchUpRows s={s} save={save} onError={fail} />

      <QuietHoursRows onError={fail} />
      <CalendarFeedRow onError={fail} />

      <button type="button" className="btn btn-secondary btn-sm ns-test" onClick={() => void sendTest()}>
        <Send size={14} /> Send a test notification
      </button>
    </section>
  );
}

/**
 * Catch up: on/off, the return summary, and pushes for @mentions and All-activity notebooks, plus the level of each
 * followed notebook. Turning Catch up off hides its tab and summary everywhere (the server stops collecting too).
 */
function CatchUpRows({ s, save, onError }: { s: NotificationSettings; save: (p: Partial<NotificationSettings>) => unknown; onError: (e: unknown) => void }) {
  const follow = useCatchUp((st) => st.follow);
  useEffect(() => {
    if (s.catchUp && !follow) void loadFollow();
  }, [s.catchUp, follow]);
  const saveCatchUp = async (p: Partial<NotificationSettings>) => {
    await save(p);
    void refreshCatchUpCount(); // shows or hides the bell's tab right away
  };
  const levels: { value: FollowLevel; label: string }[] = [
    { value: 'all', label: t('follow.all') },
    { value: 'catchup', label: t('follow.catchup') },
    { value: 'muted', label: t('follow.muted') },
  ];
  const notebooks = follow?.filter((f) => f.scope === 'notebook') ?? [];
  return (
    <>
      <h3 className="ns-group">{t('settings.catchUpTitle')}</h3>
      <div className="ns-row">
        <History size={16} />
        <div className="ns-text">
          <div>{t('settings.catchUp')}</div>
          <div className="muted small">{t('settings.catchUpHint')}</div>
        </div>
        <Toggle label={t('settings.catchUp')} checked={s.catchUp} onChange={(v) => void saveCatchUp({ catchUp: v })} />
      </div>
      <div className="ns-row">
        <MessageSquareQuote size={16} />
        <div className="ns-text">
          <div>{t('settings.catchUpToast')}</div>
          <div className="muted small">{t('settings.catchUpToastHint')}</div>
        </div>
        <Toggle label={t('settings.catchUpToast')} checked={s.catchUp && s.catchUpToast} disabled={!s.catchUp} onChange={(v) => void saveCatchUp({ catchUpToast: v })} />
      </div>
      <div className="ns-row">
        <AtSign size={16} />
        <div className="ns-text">
          <div>{t('settings.pushMentions')}</div>
          <div className="muted small">{t('settings.pushMentionsHint')}</div>
        </div>
        <Toggle label={t('settings.pushMentions')} checked={s.pushMentions} onChange={(v) => void save({ pushMentions: v })} />
      </div>
      <div className="ns-row">
        <BellRing size={16} />
        <div className="ns-text">
          <div>{t('settings.pushFollowed')}</div>
          <div className="muted small">{t('settings.pushFollowedHint')}</div>
        </div>
        <Toggle label={t('settings.pushFollowed')} checked={s.pushFollowed} onChange={(v) => void save({ pushFollowed: v })} />
      </div>
      {s.catchUp && notebooks.length > 0 && (
        <div className="ns-row ns-follow">
          <BookOpen size={16} />
          <div className="ns-text">
            <div>{t('settings.followed')}</div>
            <div className="muted small">{t('settings.followedHint')}</div>
            <ul className="ns-follow-list">
              {notebooks.map((f) => (
                <li key={f.id}>
                  <span className="ns-follow-name">{f.name}</span>
                  <select className="input input-sm" aria-label={f.name} value={f.level} onChange={(e) => void setFollowLevel(f.id, e.target.value as FollowLevel).catch(onError)}>
                    {levels.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}

/** Private .ics feed of your dated tasks, for Apple / Google Calendar. */
function CalendarFeedRow({ onError }: { onError: (e: unknown) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    notificationsApi
      .calendarFeed()
      .then((r) => setEnabled(r.enabled))
      .catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const create = async () => {
    try {
      const r = await notificationsApi.resetCalendarFeed();
      setEnabled(true);
      setUrl(new URL(apiUrl(r.path), document.baseURI).href);
    } catch (e) {
      onError(e);
    }
  };
  const disable = async () => {
    try {
      await notificationsApi.disableCalendarFeed();
      setEnabled(false);
      setUrl(null);
    } catch (e) {
      onError(e);
    }
  };
  if (enabled === null) return null;
  return (
    <div className="ns-row">
      <CalendarDays size={16} />
      <div className="ns-text">
        <div>Calendar feed</div>
        <div className="muted small">
          {url
            ? 'Copy this private link into Apple or Google Calendar (“subscribe by URL”). It is shown only now; anyone with it can see your dated tasks.'
            : enabled
              ? 'On. Reset the link to see it again (the old one stops working).'
              : 'Subscribe to your tasks with due dates from any calendar app'}
        </div>
        {url && (
          <div className="ns-feed">
            <input className="input input-sm" readOnly value={url} aria-label="Calendar feed URL" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => platform.openExternal(url.replace(/^https?:/, 'webcal:'))}>
              Subscribe
            </button>
          </div>
        )}
      </div>
      {enabled && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void disable()}>
          Turn off
        </button>
      )}
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void create()}>
        {enabled ? 'Reset link' : 'Create link'}
      </button>
    </div>
  );
}

/** Quiet hours per workspace: reminders inside the window wait until it ends. */
function QuietHoursRows({ onError }: { onError: (e: unknown) => void }) {
  const workspaces = useStore((s) => s.workspaces);
  const [list, setList] = useState<QuietHours[] | null>(null);
  useEffect(() => {
    notificationsApi.quietHours().then(setList).catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!list) return null;
  const set = async (workspaceId: string, start: string, end: string) => {
    const prev = list;
    setList([...list.filter((q) => q.workspaceId !== workspaceId), { workspaceId, start, end }]);
    try {
      await notificationsApi.setQuietHours(workspaceId, start, end);
    } catch (e) {
      setList(prev);
      onError(e);
    }
  };
  const clear = async (workspaceId: string) => {
    const prev = list;
    setList(list.filter((q) => q.workspaceId !== workspaceId));
    try {
      await notificationsApi.clearQuietHours(workspaceId);
    } catch (e) {
      setList(prev);
      onError(e);
    }
  };
  return (
    <>
      {workspaces.map((w) => {
        const q = list.find((x) => x.workspaceId === w.id);
        return (
          <div className="ns-row" key={w.id}>
            <Moon size={16} />
            <div className="ns-text">
              <div>Quiet hours{workspaces.length > 1 ? ` · ${w.name}` : ''}</div>
              <div className="muted small">Reminders for this workspace wait until quiet hours end</div>
            </div>
            {q && (
              <span className="ns-range">
                <input type="time" className="input input-sm" aria-label={`Quiet hours start for ${w.name}`} value={q.start} onChange={(e) => e.target.value && void set(w.id, e.target.value, q.end)} />
                <span className="muted">–</span>
                <input type="time" className="input input-sm" aria-label={`Quiet hours end for ${w.name}`} value={q.end} onChange={(e) => e.target.value && void set(w.id, q.start, e.target.value)} />
              </span>
            )}
            <Toggle label={`Quiet hours for ${w.name}`} checked={!!q} onChange={(v) => void (v ? set(w.id, '22:00', '07:00') : clear(w.id))} />
          </div>
        );
      })}
    </>
  );
}

function Toggle({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} className={`ns-switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}
