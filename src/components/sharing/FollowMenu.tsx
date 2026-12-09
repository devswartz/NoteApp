// Notebook menu → "Follow ▸": All activity / Catch-up only (default) / Muted. Owner: Collaboration & Access.
// Shown only when Catch up is on and the notebook is one of your Catch up scopes (shared with someone else):
// a notebook only you can see has nothing to follow, so its menu doesn't change.
import { BellDot, BellOff, BellRing, ChevronLeft, ChevronRight, History, Rss } from 'lucide-react';
import { MenuItem, MenuSeparator } from '../ui.tsx';
import { errorToast } from '../../store.ts';
import { t } from '../../i18n/index.ts';
import { openNotificationPanel, setFollowLevel, useCatchUp, type FollowLevel } from './catchup.ts';

const LEVELS: { level: FollowLevel; icon: typeof BellRing; label: 'follow.all' | 'follow.catchup' | 'follow.muted'; note: 'follow.allNote' | 'follow.catchupNote' | 'follow.mutedNote' }[] = [
  { level: 'all', icon: BellRing, label: 'follow.all', note: 'follow.allNote' },
  { level: 'catchup', icon: BellDot, label: 'follow.catchup', note: 'follow.catchupNote' },
  { level: 'muted', icon: BellOff, label: 'follow.muted', note: 'follow.mutedNote' },
];

const useFollowItem = (id: string) => useCatchUp((s) => (s.enabled ? s.follow?.find((f) => f.id === id) : undefined));

/** The "Follow ▸" row of the main menu (nothing when this notebook isn't followable). */
export function FollowMenuEntry({ notebookId, open }: { notebookId: string; open: () => void }) {
  const item = useFollowItem(notebookId);
  if (!item) return null;
  return (
    <MenuItem icon={<Rss size={15} />} onSelect={open} keepOpen hint={<ChevronRight size={13} />}>
      {t('follow.menu')}
    </MenuItem>
  );
}

/** The sub-view: three radio items, then "Catch up on this notebook". */
export function FollowMenuItems({ notebookId, onBack }: { notebookId: string; onBack: () => void }) {
  const item = useFollowItem(notebookId);
  return (
    <div className="menu" role="menu" aria-label={t('follow.menu')}>
      <MenuItem icon={<ChevronLeft size={15} />} onSelect={onBack} keepOpen>
        {t('follow.menu')}
      </MenuItem>
      <MenuSeparator />
      {LEVELS.map((l) => (
        <MenuItem
          key={l.level}
          icon={<l.icon size={15} />}
          checked={(item?.level ?? 'catchup') === l.level}
          note={t(l.note)}
          onSelect={() => void setFollowLevel(notebookId, l.level).catch(errorToast)}
        >
          {t(l.label)}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem icon={<History size={15} />} onSelect={() => openNotificationPanel('catchup', notebookId)}>
        {t('follow.catchUpHere')}
      </MenuItem>
    </div>
  );
}
