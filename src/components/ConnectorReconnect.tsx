// The AI connector reconnect prompt (ADR-082, docs/design/adr-082-notivelo.md). Once the server lists the identity core
// as the connectors' sign-in (MCP_AS=core, step N2), people whose Claude/ChatGPT connection was made with Notivelo's own
// sign-in must remove it and add it again once, before the announced end date (MCP_OAUTH_END_DATE, N4).
// GET /api/me → connectorReconnect says whether that applies to this user (shared/types.ts ConnectorReconnect).
//
//   ConnectorReconnectBanner  a dismissible banner (closing it hides it for a week), linking to Settings
//   ConnectorReconnectNotice  Settings → Connected apps: the steps, and a link to the core's Connected apps page
//   ReconnectSteps            the step-by-step guide for Claude, Claude Code and ChatGPT (also on the consent page)
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plug, X } from 'lucide-react';
import { get } from '../api.ts';
import { platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { APP_NAME } from '../../shared/config.ts';
import type { ConnectorReconnect } from '../../shared/types.ts';

const DISMISSED_KEY = 'noteapp.connectorReconnect.dismissedAt';
const WEEK_MS = 7 * 864e5;

/** Whether the banner shows now: not closed in the last week. Exported for tests. */
export function reconnectBannerDue(dismissedAt: string | null, now = Date.now()): boolean {
  const at = Number(dismissedAt);
  return !dismissedAt || !Number.isFinite(at) || now - at >= WEEK_MS || at > now;
}

/** The end date as the user reads it, or null. Exported for tests. */
export function formatEndDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Whether the end date has passed (the old connections have stopped). */
const ended = (iso: string | null | undefined, now = Date.now()) => !!iso && Date.parse(iso) <= now;

/** connectorReconnect from GET /me (null while loading, or when the server is older and doesn't send it). */
export function useConnectorReconnect(): ConnectorReconnect | null {
  const [state, setState] = useState<ConnectorReconnect | null>(null);
  useEffect(() => {
    let live = true;
    get<{ connectorReconnect?: ConnectorReconnect }>('/me')
      .then((me) => live && setState(me.connectorReconnect ?? null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return state;
}

/** One line saying what is happening, with the date when one is announced. */
function headline(r: Pick<ConnectorReconnect, 'endDate'>): string {
  const date = formatEndDate(r.endDate);
  if (date && ended(r.endDate)) return t('connectorReconnect.ended', { appName: APP_NAME, date });
  if (date) return t('connectorReconnect.before', { appName: APP_NAME, date });
  return t('connectorReconnect.soon', { appName: APP_NAME });
}

export function ConnectorReconnectBanner() {
  const r = useConnectorReconnect();
  const [dismissed, setDismissed] = useState(() => !reconnectBannerDue(platform.kv.get(DISMISSED_KEY)));
  if (!r?.needed || dismissed) return null;
  return (
    <div className="new-app-banner connector-banner" role="status" data-testid="connector-reconnect-banner">
      <span>{headline(r)}</span>
      <Link className="btn btn-sm btn-primary" to="/settings?s=connected-apps">
        <Plug size={14} aria-hidden /> {t('connectorReconnect.how')}
      </Link>
      <button
        type="button"
        className="offline-x"
        aria-label={t('connectorReconnect.later')}
        title={t('connectorReconnect.later')}
        onClick={() => {
          platform.kv.set(DISMISSED_KEY, String(Date.now()));
          setDismissed(true);
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}

/** The step-by-step guide: remove the old connector, add it again with the same address, sign in. */
export function ReconnectSteps({ connectorUrl }: { connectorUrl: string }) {
  const url = <code className="connector-url">{connectorUrl}</code>;
  const step = (key: Parameters<typeof t>[0]) => t(key, { appName: APP_NAME });
  return (
    <div className="connector-steps" data-testid="connector-reconnect-steps">
      <h3 className="setting-title">{t('connectorReconnect.claudeTitle')}</h3>
      <ol className="small">
        <li>{step('connectorReconnect.claude1')}</li>
        <li>{step('connectorReconnect.claude2')}</li>
        <li>
          {step('connectorReconnect.claude3')} {url}
        </li>
        <li>{step('connectorReconnect.signIn')}</li>
      </ol>
      <p className="muted small">{step('connectorReconnect.claudeCode')}</p>
      <h3 className="setting-title">{t('connectorReconnect.chatgptTitle')}</h3>
      <ol className="small">
        <li>{step('connectorReconnect.chatgpt1')}</li>
        <li>{step('connectorReconnect.chatgpt2')}</li>
        <li>
          {step('connectorReconnect.chatgpt3')} {url}
        </li>
        <li>{step('connectorReconnect.signIn')}</li>
      </ol>
    </div>
  );
}

/** Settings → Connected apps: the reconnect guide while it is needed, and where core-made connections are listed. */
export function ConnectorReconnectNotice() {
  const r = useConnectorReconnect();
  if (!r || (!r.needed && !r.appsUrl)) return null;
  const apps = r.appsUrl ? (
    <p className="muted small" style={{ marginBottom: 0 }}>
      {t('connectorReconnect.appsPage', { appName: APP_NAME })}{' '}
      <a href={r.appsUrl} target="_blank" rel="noreferrer" onClick={(e) => (e.preventDefault(), platform.openExternal(r.appsUrl!))}>
        {t('connectorReconnect.appsLink')}
      </a>
    </p>
  ) : null;
  if (!r.needed)
    return (
      <section className="card" data-testid="connector-apps-link">
        {apps}
      </section>
    );
  return (
    <section className="card connector-reconnect" role="note" data-testid="connector-reconnect-notice">
      <p style={{ marginTop: 0 }}>
        <strong>{headline(r)}</strong>
      </p>
      <p className="muted small">{t('connectorReconnect.why', { appName: APP_NAME })}</p>
      <ReconnectSteps connectorUrl={r.connectorUrl} />
      {apps}
    </section>
  );
}
