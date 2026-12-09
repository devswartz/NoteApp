// The bell's "Catch up" tab: others' changes, grouped by notebook, then page. Owner: Collaboration & Access.
//   PROJECTS                                   [✓✓]
//   Roadmap                                       ×
//   Ann, Sam · 2 hours ago
//   3 comments · edited
//   “Ship it on Friday…”
import { formatDistanceToNow } from 'date-fns';
import { CheckCheck, Lock, X } from 'lucide-react';
import { t, type MessageKey } from '../../i18n/index.ts';
import { catchUpHref, countParts, loadCatchUp, loadMoreCatchUp, markCatchUpRead, useCatchUp, type CatchUpGroup, type CatchUpPage } from './catchup.ts';

export function CatchUpList({ onOpen }: { onOpen: (href: string) => void }) {
  const list = useCatchUp((s) => s.list);
  const loading = useCatchUp((s) => s.loading);
  const offline = useCatchUp((s) => s.offline);
  const scope = useCatchUp((s) => s.scope);
  const shown = list?.items.reduce((n, g) => n + g.pages.length, 0) ?? 0;
  const more = list ? Math.max(0, list.total_pages - shown) : 0;
  const scopeName = scope ? (list?.items.find((g) => g.notebook?.id === scope)?.notebook?.name ?? null) : null;
  return (
    <div className="inbox-list catchup-list" role="list" aria-busy={loading || undefined}>
      {offline && <p className="muted small catchup-note">{t('catchup.offline')}</p>}
      {scope && (
        <div className="catchup-scope muted small">
          <span>{scopeName}</span>
          <button type="button" className="link-btn" onClick={() => void loadCatchUp(null)}>
            {t('catchup.showAll')}
          </button>
        </div>
      )}
      {!list && loading && <p className="muted small inbox-empty">{t('catchup.loading')}</p>}
      {list && !list.items.length && !loading && <p className="muted small inbox-empty">{t('catchup.empty')}</p>}
      {list?.items.map((g) => (
        <Group key={g.notebook?.id ?? 'shared'} g={g} onOpen={onOpen} />
      ))}
      {more > 0 && list?.next_cursor && (
        <button type="button" className="btn-ghost btn-sm catchup-more" onClick={() => void loadMoreCatchUp()}>
          {more === 1 ? t('catchup.moreOne') : t('catchup.more', { count: more })}
        </button>
      )}
    </div>
  );
}

function Group({ g, onOpen }: { g: CatchUpGroup; onOpen: (href: string) => void }) {
  return (
    <div className="catchup-group" role="group" aria-label={g.notebook?.name ?? t('catchup.sharedWithMe')}>
      <div className="catchup-nb">
        <span className="catchup-nb-name">{g.notebook?.name ?? t('catchup.sharedWithMe')}</span>
        {g.notebook && (
          <button type="button" className="btn-ghost icon-btn catchup-x" title={t('catchup.markNotebookRead')} aria-label={t('catchup.markNotebookRead')} onClick={() => void markCatchUpRead(g.notebook!.id)}>
            <CheckCheck size={14} />
          </button>
        )}
      </div>
      {g.pages.map((p) => (
        <Row key={p.id} g={g} p={p} onOpen={onOpen} />
      ))}
    </div>
  );
}

function Row({ g, p, onOpen }: { g: CatchUpGroup; p: CatchUpPage; onOpen: (href: string) => void }) {
  const names = p.actors.slice(0, 2).map((a) => a.name).join(', ');
  const who = p.actors.length > 2 ? t('catchup.andOthers', { names, count: p.actors.length - 2 }) : names;
  const counts = countParts(p.counts)
    .map(({ key, n }) => t(`catchup.${key}.${n === 1 ? 'one' : 'many'}` as MessageKey, { count: n }))
    .join(' · ');
  return (
    <div className="catchup-row" role="listitem">
      <button type="button" className="inbox-row catchup-open" onClick={() => onOpen(catchUpHref(g, p))}>
        <span className="inbox-text">
          <span className="inbox-title catchup-title">
            {p.locked && <Lock size={12} aria-label={t('catchup.locked')} />}
            {p.title || t('catchup.untitled')}
          </span>
          <span className="muted small">
            {who}
            {who && ' · '}
            {formatDistanceToNow(new Date(p.latest_at), { addSuffix: true })}
          </span>
          {counts && <span className="catchup-counts small">{counts}</span>}
          {p.snippet && <span className="inbox-body">{p.snippet}</span>}
        </span>
      </button>
      <button type="button" className="btn-ghost icon-btn catchup-x" title={t('catchup.markPageRead')} aria-label={t('catchup.markPageRead')} onClick={() => void markCatchUpRead(p.id)}>
        <X size={14} />
      </button>
    </div>
  );
}
