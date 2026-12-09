// The return summary: one toast when you come back. Owner: Collaboration & Access.
//
// When the app opens or comes back to the foreground, reload the inbox (the bell's unread badge, read state synced
// across devices by the server) and the Catch up count, then show at most one toast:
//   - unread @mentions newer than the last time this device showed them (as before):
//       You were mentioned in “Roadmap”        [Open] [×]
//       3 new mentions · newest in “Roadmap”   [Open] [×]
//   - after 8 h or more away (once per return, per device), merged with Catch up:
//       2 mentions · 14 changes in 3 notebooks [Open] [×]
//     Only when Catch up and its summary are on (GET /catchup/count: enabled, toast). Never two toasts.
//
// Also keeps the Catch up state fresh (count on focus / every 5 min, follow levels) and tells the server which page
// you looked at for 3 s (it drops out of Catch up).
//
//   {user && <MentionCatchUp />}   // inside the router (App.tsx)
import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { toast, useStore } from '../../store.ts';
import { platform } from '../../platform/index.ts';
import { t } from '../../i18n/index.ts';
import { loadInbox, markRead, mentionsSeenKey as SEEN_KEY, notificationHref, unseenMentions, useInbox } from './inbox.ts';
import { loadFollow, openNotificationPanel, pageLeft, refreshCatchUpCount, reportPageSeen, resetCatchUp, useCatchUp } from './catchup.ts';
/** A device that has never shown the notice looks back this far. */
const FIRST_LOOKBACK_MS = 24 * 3600_000;
/** Foregrounding more often than this doesn't reload. */
const MIN_GAP_MS = 30_000;
/** Away at least this long: the summary includes Catch up. */
export const AWAY_MS = 8 * 3600_000;
/** The Catch up count is refreshed this often while the app is visible. */
const COUNT_EVERY_MS = 5 * 60_000;
/** A page open in the foreground this long counts as seen. */
const SEEN_AFTER_MS = 3000;

/** Per device and user: when the app was last in the foreground. */
const activeKey = (userId: string) => `noteapp.lastActive.${userId}`;

/** “Ann mentioned you in “Roadmap”” → “Roadmap” (the page name in a mention title). */
const pageOf = (title: string) => title.match(/“([^”]*)”\s*$/)?.[1] ?? null;

export function mentionNoticeText(count: number, newestTitle: string): string {
  const page = pageOf(newestTitle);
  if (count === 1) return page ? t('mentions.catchUpOne', { page }) : newestTitle;
  return page ? t('mentions.catchUpMany', { count, page }) : t('mentions.catchUpCount', { count });
}

/** “2 mentions · 14 changes in 3 notebooks” (either part may be missing). */
export function returnSummaryText(mentions: number, changes: number, notebooks: number): string {
  const parts: string[] = [];
  if (mentions) parts.push(mentions === 1 ? t('catchup.toastMentionsOne') : t('catchup.toastMentionsMany', { count: mentions }));
  if (changes)
    parts.push(
      t('catchup.toastChanges', {
        changes: changes === 1 ? t('catchup.changesOne') : t('catchup.changesMany', { count: changes }),
        notebooks: notebooks === 1 ? t('catchup.notebooksOne') : t('catchup.notebooksMany', { count: notebooks }),
      }),
    );
  return parts.join(' · ');
}

export function MentionCatchUp() {
  const userId = useStore((s) => s.user?.id);
  const navigate = useNavigate();
  useEffect(() => {
    if (!userId) return;
    resetCatchUp();
    let last = 0;
    let cancelled = false;
    const stamp = () => platform.kv.set(activeKey(userId), new Date().toISOString());
    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      // How long this device was away (first run: not away, so no summary).
      const prev = platform.kv.get(activeKey(userId));
      const away = prev ? Date.now() - Date.parse(prev) : 0;
      stamp();
      const [count] = await Promise.all([refreshCatchUpCount(), loadInbox().catch(() => null)]);
      if (cancelled || useStore.getState().user?.id !== userId) return;
      if (useCatchUp.getState().enabled && useCatchUp.getState().follow === null) void loadFollow();
      const seen = platform.kv.get(SEEN_KEY(userId)) ?? new Date(Date.now() - FIRST_LOOKBACK_MS).toISOString();
      const fresh = unseenMentions(useInbox.getState().items, seen);
      const changes = away >= AWAY_MS && count?.enabled && count.toast ? count.changes : 0;
      if (!fresh.length && !changes) return;
      if (fresh.length) platform.kv.set(SEEN_KEY(userId), fresh[0].createdAt);
      const newest = fresh[0];
      if (!changes) {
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
        return;
      }
      toast(returnSummaryText(fresh.length, changes, count!.notebooks), {
        sticky: true,
        action: { label: t('catchup.toastOpen'), run: () => openNotificationPanel(fresh.length ? 'you' : 'catchup') },
      });
    };
    void check();
    const onVisible = () => {
      if (document.visibilityState === 'hidden') stamp();
      else void check();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      stamp();
      if (useCatchUp.getState().enabled) void refreshCatchUpCount();
    }, COUNT_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    window.addEventListener('pagehide', stamp);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pagehide', stamp);
    };
  }, [userId, navigate]);
  return <PageSeen />;
}

/** The open page: after 3 s in the foreground it leaves Catch up; leaving it refreshes the panel (edits clear items). */
function PageSeen() {
  const { pathname } = useLocation();
  const pageId = pathname.match(/^\/w\/[^/]+\/p\/([^/?#]+)/)?.[1] ?? null;
  const enabled = useCatchUp((s) => s.enabled === true);
  useEffect(() => {
    if (!pageId || !enabled) return;
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = window.setTimeout(() => void reportPageSeen(pageId), SEEN_AFTER_MS);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
      pageLeft();
    };
  }, [pageId, enabled]);
  return null;
}
