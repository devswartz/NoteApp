// The old Tauri desktop app on Windows (apps/desktop) is retired: its users move to the native Windows app (Microsoft
// Store). Inside that app only, a banner asks them to install it. Closing it hides it for a day; it comes back until
// they switch. Never on the web, the Tauri Mac build, the Capacitor apps or the native apps (which don't run this UI).
import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { detectPlatform, platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { APP_NAME } from '../../shared/config.ts';

/** Notivelo in the Microsoft Store (Store ID 9P4N50QX0D51, docs/store/windows-store-updates.md). Opens in the browser. */
export const MS_STORE_URL = 'https://apps.microsoft.com/detail/9P4N50QX0D51';
const DISMISSED_KEY = 'noteapp.newWindowsApp.dismissedAt';
const DAY_MS = 864e5;

/** Whether this is the old Tauri app on Windows. Exported for tests. */
export function isTauriWindows(kind = detectPlatform(), ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return kind === 'tauri' && /Windows/.test(ua);
}

/** Whether the banner shows now: not closed in the last day. Exported for tests. */
export function bannerDue(dismissedAt: string | null, now = Date.now()): boolean {
  const t = Number(dismissedAt);
  return !dismissedAt || !Number.isFinite(t) || now - t >= DAY_MS || t > now;
}

export function NewWindowsAppBanner() {
  const [show, setShow] = useState(() => isTauriWindows() && bannerDue(platform.kv.get(DISMISSED_KEY)));
  if (!show) return null;
  return (
    <div className="new-app-banner" role="status" data-testid="new-windows-app-banner">
      <span>{t('newWindowsApp.message', { appName: APP_NAME })}</span>
      <button type="button" className="btn btn-sm btn-primary" onClick={() => platform.openExternal(MS_STORE_URL)}>
        <Download size={14} aria-hidden /> {t('newWindowsApp.install')}
      </button>
      <button
        type="button"
        className="offline-x"
        aria-label={t('newWindowsApp.later')}
        title={t('newWindowsApp.later')}
        onClick={() => {
          platform.kv.set(DISMISSED_KEY, String(Date.now()));
          setShow(false);
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}
