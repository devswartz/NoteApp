// Offers to reload when a new version of the app is ready (service worker on the web, updater in shells).
import { useEffect } from 'react';
import { t } from '../i18n/index.ts';
import { leavePage } from '../lib/freshPage.ts';
import { anyModuleLoaded, workToLose } from '../modules/lifecycle.ts';
import { platform } from '../platform/index.ts';
import { toast } from '../store.ts';
import { unsavedMessage } from '../store/session.ts';
import { confirmDialog } from './shell/dialogs.tsx';

/** How long the new version gets to take the page over before it is simply loaded again. */
const TAKEOVER_MAX_MS = 3_000;

/**
 * Reload into the new version. A reload we start ourselves asks first when a module (Docs, Sheets, Slides, Files) holds
 * something the server has not confirmed: Files keeps uploading after it is left, so nothing on the screen may show it.
 * Resolves false when the user chose to stay. With no module loaded (always so in the desktop and mobile shells)
 * this is `apply()` and nothing else.
 */
export async function reloadForUpdate(apply: () => void): Promise<boolean> {
  if (!anyModuleLoaded()) {
    apply();
    return true;
  }
  const work = workToLose();
  if (work) {
    const go = await confirmDialog({
      title: t('signOut.unsaved.title'),
      message: unsavedMessage(work, 'reload'),
      confirmLabel: t('update.reload'),
    });
    if (!go) return false;
  }
  // Asked (or nothing to lose): leave without the browser's own question, modules ended first. They cannot be used
  // again on this page, so it is loaded again even if the new version never takes over.
  void leavePage(() => {
    apply();
    setTimeout(() => window.location.reload(), TAKEOVER_MAX_MS);
  });
  return true;
}

export function AppUpdates() {
  useEffect(() => {
    const offer = (apply: () => void) =>
      toast(t('update.available'), {
        sticky: true,
        // Staying keeps the offer on the screen.
        action: { label: t('update.reload'), run: () => void reloadForUpdate(apply).then((gone) => gone || offer(apply)) },
      });
    return platform.appUpdates.subscribe(offer);
  }, []);
  return null;
}
