// The notification bell: unread badge + inbox popover with two tabs. Owner: Collaboration & Access.
//   For you  — mentions, replies, assignments, shares, reminders (the badge counts these, and only these)
//   Catch up — others' changes in notebooks you follow (CatchUpList.tsx); hidden when Catch up is off
//
//   <NotificationBell />   // place in the sidebar header / mobile top bar
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import { AtSign, Bell, Check, CheckCheck, KeyRound, MessageSquare, Share2, UserPlus, AlarmClock, X, Trash2 } from 'lucide-react';
import { Avatar, Popover, Tabs } from '../ui.tsx';
import { useStore } from '../../store.ts';
import { SwipeRow } from '../shell/SwipeRow.tsx';
import { clearRead, dismiss, loadInbox, markAllRead, markRead, mentionsSeenKey, notificationHref, resetInbox, useInbox } from './inbox.ts';
import { claimOpenRequest, loadCatchUp, markCatchUpRead, refreshCatchUpCount, useCatchUp } from './catchup.ts';
import { CatchUpList } from './CatchUpList.tsx';
import { platform } from '../../platform/index.ts';
import { t } from '../../i18n/index.ts';
import type { AppNotification } from '../../../shared/types.ts';
import './inbox.css';

const ICON: Record<string, typeof Bell> = { mention: AtSign, comment: MessageSquare, shared: Share2, invite: UserPlus, assigned: UserPlus, reminder: AlarmClock, access_request: KeyRound };
type Tab = 'you' | 'catchup';

export function NotificationBell({ size = 18 }: { size?: number }) {
  const { items, unread } = useInbox();
  const userId = useStore((s) => s.user?.id);
  const catchUpOn = useCatchUp((s) => s.enabled === true);
  const catchUpPages = useCatchUp((s) => (s.enabled ? (s.count?.pages ?? 0) : 0));
  const catchUpListed = useCatchUp((s) => s.list?.total_pages ?? 0);
  const openRequest = useCatchUp((s) => s.openRequest);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('you');
  // Read notifications are cleared from For you; "Show read" brings them back until the panel closes.
  const [showRead, setShowRead] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    // (Re)load for whoever is signed in; a different account must never see the previous inbox.
    resetInbox();
    if (userId) void loadInbox().catch(() => {});
  }, [userId]);

  const showTab = (next: Tab) => {
    setTab(next);
    if (next === 'catchup') void loadCatchUp();
  };
  const openPanel = (next: Tab) => {
    // Opening the inbox counts as seeing these mentions: the return summary won't repeat them on this device.
    if (userId) platform.kv.set(mentionsSeenKey(userId), new Date().toISOString());
    void refreshCatchUpCount();
    showTab(next);
    setShowRead(false);
    setOpen(true);
  };

  // The toast or a notebook's "Catch up on this notebook" asks for the panel: the first visible bell opens it.
  useEffect(() => {
    if (!openRequest || !anchor.current?.offsetParent || !claimOpenRequest(openRequest.seq)) return;
    openPanel(openRequest.tab === 'catchup' && !catchUpOn ? 'you' : openRequest.tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);

  // Catch up turned off while the panel shows it: back to For you.
  useEffect(() => {
    if (!catchUpOn && tab === 'catchup') setTab('you');
  }, [catchUpOn, tab]);

  const openItem = (n: AppNotification) => {
    void markRead(n.id);
    setOpen(false);
    const href = notificationHref(n);
    if (href) navigate(href);
  };

  const onCatchUp = catchUpOn && tab === 'catchup';
  const canMarkAll = onCatchUp ? catchUpListed > 0 : unread > 0 || items.some((n) => !n.readAt);
  const readCount = items.filter((n) => n.readAt).length;
  const shown = showRead ? items : items.filter((n) => !n.readAt);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="btn-ghost icon-btn bell-btn"
        aria-label={unread ? t('inbox.bellUnread', { count: unread }) : t('inbox.title')}
        title={t('inbox.title')}
        onClick={() => (open ? setOpen(false) : openPanel('you'))}
      >
        <Bell size={size} />
        {unread > 0 && <span className="bell-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} placement="bottom-start" className="inbox-pop">
        <div className="inbox-head">
          <strong>{t('inbox.title')}</strong>
          <span className="inbox-actions">
            {canMarkAll && (
              <button className="btn-ghost btn-sm" onClick={() => void (onCatchUp ? markCatchUpRead('all') : markAllRead())}>
                <CheckCheck size={14} /> {t('inbox.markAllRead')}
              </button>
            )}
            {!onCatchUp && readCount > 0 && (
              <button className="btn-ghost btn-sm" onClick={() => void clearRead()}>
                {t('inbox.clearRead')}
              </button>
            )}
          </span>
        </div>
        {catchUpOn && (
          <Tabs<Tab>
            className="inbox-tabs"
            label={t('inbox.tabs')}
            value={tab}
            onChange={showTab}
            tabs={[
              { value: 'you', label: t('inbox.forYou') },
              // A quiet grey count; never red, never in the badge.
              { value: 'catchup', label: t('inbox.catchUp'), count: catchUpPages > 0 ? catchUpPages : undefined },
            ]}
          />
        )}
        {onCatchUp ? (
          <CatchUpList onOpen={(href) => (setOpen(false), navigate(href))} />
        ) : (
          <div className="inbox-list" role="list">
            {!shown.length && <p className="muted small inbox-empty">{t('inbox.empty')}</p>}
            {shown.map((n) => (
              <InboxRow key={n.id} n={n} onOpen={() => openItem(n)} onRead={() => void markRead(n.id)} onDismiss={() => void dismiss(n.id)} />
            ))}
          </div>
        )}
        {!onCatchUp && readCount > 0 && (
          <button type="button" className="link-btn small inbox-show-read" aria-expanded={showRead} onClick={() => setShowRead((v) => !v)}>
            {showRead ? t('inbox.hideRead') : t('inbox.showRead', { count: readCount })}
          </button>
        )}
      </Popover>
    </>
  );
}

// On touch screens: swipe left to dismiss, right to mark read (the buttons do the same for mouse and keyboard).
function InboxRow({ n, onOpen, onRead, onDismiss }: { n: AppNotification; onOpen: () => void; onRead: () => void; onDismiss: () => void }) {
  const actor = useStore((s) => s.members.find((m) => m.id === n.actorId));
  const Icon = ICON[n.kind] ?? Bell;
  return (
    <SwipeRow
      right={n.readAt ? undefined : { label: t('inbox.markRead'), icon: <Check size={18} />, tone: 'success', onTrigger: onRead }}
      left={{ label: t('inbox.dismiss'), icon: <Trash2 size={18} />, tone: 'danger', onTrigger: onDismiss }}
    >
      <div className={`inbox-item ${n.readAt ? '' : 'is-unread'}`} role="listitem">
        <button type="button" className={`inbox-row ${n.readAt ? '' : 'is-unread'}`} onClick={onOpen}>
          <span className="inbox-avatar">
            {actor ? <Avatar user={actor} size={28} /> : <span className="inbox-icon"><Icon size={15} /></span>}
          </span>
          <span className="inbox-text">
            <span className="inbox-title">{n.title}</span>
            {n.body && <span className="inbox-body">{n.body}</span>}
            <span className="muted small">{formatDistanceToNow(new Date(n.createdAt), { addSuffix: true })}</span>
          </span>
          {!n.readAt && <span className="inbox-dot" aria-label={t('inbox.unreadDot')} />}
        </button>
        <span className="inbox-row-actions">
          {!n.readAt && (
            <button type="button" className="btn-ghost icon-btn catchup-x" title={t('inbox.markRead')} aria-label={t('inbox.markRead')} onClick={() => void markRead(n.id)}>
              <X size={14} />
            </button>
          )}
          <button type="button" className="btn-ghost icon-btn catchup-x" title={t('inbox.dismiss')} aria-label={t('inbox.dismiss')} onClick={onDismiss}>
            <Trash2 size={14} />
          </button>
        </span>
      </div>
    </SwipeRow>
  );
}
