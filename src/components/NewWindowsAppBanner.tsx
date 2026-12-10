// The old Tauri desktop app on Windows (apps/desktop) is retired: its users move to the native Windows app. Inside that
// app only, a banner asks them to install it. Closing it hides it for a day; it comes back until they switch. Never on
// the web, the Tauri Mac build, the Capacitor apps or the native apps (which don't run this UI).
//
// Install downloads the native app's installer from the website, not the Microsoft Store (the Store is often behind the
// website, and the Tauri app was never in the Store: every copy came from the website / GitHub, so there is no Store
// copy to send back there). The browser downloads it; the user runs it.
import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { detectPlatform, platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { APP_NAME, DOWNLOADS_URL } from '../../shared/config.ts';
const DISMISSED_KEY = 'noteapp.newWindowsApp.dismissedAt';
const DAY_MS = 864e5;

/** Whether this is the old Tauri app on Windows. Exported for tests. */
export function isTauriWindows(kind = detectPlatform(), ua = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return kind === 'tauri' && /Windows/.test(ua);
}

export type WindowsArch = 'x64' | 'arm64';

/**
 * The newest native installer for this architecture: the website's download page links the same files
 * (site/src/build.py, /download/ is the homelab's mirror of the latest GitHub release's Notivelo-Setup-<v>-<arch>.exe,
 * i.e. latest.json's windows-native-* entries). Exported for tests.
 */
export function installerUrl(arch: WindowsArch): string {
  return `${DOWNLOADS_URL}/Notivelo-Setup-${arch}.exe`;
}

type UaData = { getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string; bitness?: string }> };

/**
 * This PC's architecture. WebView2 (Chromium) answers the "architecture" client hint with "arm" on Windows on ARM; an
 * x64 WebView2 under emulation still reports "arm". Anything unknown is x64 (the x64 installer also runs on ARM, emulated).
 */
export async function windowsArch(uaData: UaData | undefined = (globalThis.navigator as { userAgentData?: UaData } | undefined)?.userAgentData): Promise<WindowsArch> {
  try {
    const v = await uaData?.getHighEntropyValues?.(['architecture', 'bitness']);
    return v?.architecture === 'arm' ? 'arm64' : 'x64';
  } catch {
    return 'x64';
  }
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
      <button type="button" className="btn btn-sm btn-primary" onClick={() => void windowsArch().then((arch) => platform.openExternal(installerUrl(arch)))}>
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
