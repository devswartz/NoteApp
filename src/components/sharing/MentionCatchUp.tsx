// Catch-up for missed mention pushes. Owner: Collaboration & Access.
//
// When the app opens or comes back to the foreground, reload the inbox (the
// bell's unread badge, read state synced across devices by the server) and,
// if there are unread @mentions newer than the last time this device showed
// them, show a small toast that opens the mention:
//   You were mentioned in “Roadmap”        [Open] [×]
//   3 new mentions · newest in “Roadmap”   [Open] [×]
//
//   {user && <MentionCatchUp />}   // inside the router (App.tsx)
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast, useStore } from '../../store.ts';
import { platform } from '../../platform/index.ts';
import { t } from '../../i18n/index.ts';
import { loadInbox, markRead, mentionsSeenKey as SEEN_KEY, notificationHref, unseenMentions, useInbox } from './inbox.ts';
/** A device that has never shown the notice looks back this far. */
const FIRST_LOOKBACK_MS = 24 * 3600_000;
/** Foregrounding more often than this doesn't reload. */
const MIN_GAP_MS = 30_000;

/** “Ann mentioned you in “Roadmap”” → “Roadmap” (the page name in a mention title). */
const pageOf = (title: string) => title.match(/“([^”]*)”\s*$/)?.[1] ?? null;

export function mentionNoticeText(count: number, newestTitle: string): string {
  const page = pageOf(newestTitle);
  if (count === 1) return page ? t('mentions.catchUpOne', { page }) : newestTitle;
  return page ? t('mentions.catchUpMany', { count, page }) : t('mentions.catchUpCount', { count });
}

export function MentionCatchUp() {
  const userId = useStore((s) => s.user?.id);
  const navigate = useNavigate();
  useEffect(() => {
    if (!userId) return;
    let last = 0;
    let cancelled = false;
    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      try {
        await loadInbox();
      } catch {
        return;
      }
      if (cancelled || useStore.getState().user?.id !== userId) return;
      const seen = platform.kv.get(SEEN_KEY(userId)) ?? new Date(Date.now() - FIRST_LOOKBACK_MS).toISOString();
      const fresh = unseenMentions(useInbox.getState().items, seen);
      if (!fresh.length) return;
      platform.kv.set(SEEN_KEY(userId), fresh[0].createdAt);
      const newest = fresh[0];
      toast(mentionNoticeText(fresh.length, newest.title), {
        sticky: true,
        action: {
          label: t('mentions.open'),
          run: () => {
            if (fresh.length === 1) void markRead(newest.id);
            const href = notificationHref(newest);
            if (href) navigate(href);
          },
        },
      });
    };
    void check();
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [userId, navigate]);
  return null;
}
