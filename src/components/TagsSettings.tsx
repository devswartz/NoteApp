// Settings → Workspaces → Tags: the workspace's tags with colour and task count; anyone who can edit adds one, owners and
// admins rename (click the name), recolour (click the dot) and delete. Viewers only look. Spec: docs/design/tag-editor.md.
import { useEffect, useRef, useState } from 'react';
import { Plus, Tag as TagIcon, Trash2 } from 'lucide-react';
import { api, del, patch, post } from '../api.ts';
import { errorToast, loadTags, toast, useStore } from '../store.ts';
import type { Tag } from '../../shared/types.ts';
import { t } from '../i18n/index.ts';
import { cleanTagName, tagNameProblem, tagUsageKey } from '../lib/tagEditor.ts';
import { Button, Dropdown, EmptyState } from './ui.tsx';
import { confirmDialog } from './shell/dialogs.tsx';
import { LabelDot } from './Labels.tsx';
import '../styles/tasks.css';

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#14b8a6', '#64748b'];

const fetchTags = (wsId: string): Promise<Tag[]> => api(`/workspaces/${wsId}/tags`);

function Swatches({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="color-menu" role="group" aria-label={t('tagEditor.colour')}>
      {COLORS.map((c) => (
        <button key={c} type="button" className={`color-swatch ${c === value ? 'is-active' : ''}`} style={{ background: c }} aria-label={t('tagEditor.colourOption', { colour: c })} aria-pressed={c === value} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

/** A name field that flags a duplicate or too-long name as you type; Enter saves, Esc cancels. */
function NameField({ initial, tags, exceptId, label, onSave, onCancel }: { initial: string; tags: Tag[]; exceptId?: string; label: string; onSave: (name: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const problem = tagNameProblem(text, tags, exceptId);
  const shown = problem === 'duplicate' || problem === 'tooLong' ? problem : null;
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  const submit = () => {
    if (problem === null) onSave(cleanTagName(text));
  };
  return (
    <div className="tag-edit-field grow">
      <input
        ref={ref}
        className="input"
        value={text}
        placeholder={t('tagEditor.namePlaceholder')}
        aria-label={label}
        aria-invalid={shown !== null}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.preventDefault(), submit());
          else if (e.key === 'Escape') (e.stopPropagation(), onCancel());
        }}
        onBlur={() => (initial ? onCancel() : undefined)}
      />
      {shown && (
        <div className="small tag-edit-error" role="alert">
          {shown === 'duplicate' ? t('tagEditor.duplicate', { name: cleanTagName(text) }) : t('tagEditor.tooLong')}
        </div>
      )}
    </div>
  );
}

export function TagsEditor() {
  const wsId = useStore((s) => s.wsId!);
  const role = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role);
  const storeTags = useStore((s) => s.tags);
  const canAdd = !!role && role !== 'viewer';
  const canManage = role === 'owner' || role === 'admin';
  const [tags, setTags] = useState<Tag[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [newColor, setNewColor] = useState(COLORS[0]);
  const [renaming, setRenaming] = useState<string | null>(null);

  // The counts come from the server's list; reload it whenever the store's tags change (here, another tab, someone else).
  const reload = () => fetchTags(wsId).then(setTags, () => undefined);
  useEffect(() => void reload(), [wsId, storeTags]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = tags ?? storeTags;
  const run = (p: Promise<unknown>) => p.then(() => Promise.all([loadTags(), reload()])).catch(errorToast);

  const remove = async (tag: Tag) => {
    const fresh = await fetchTags(wsId).catch(() => list);
    const n = fresh.find((x) => x.id === tag.id)?.taskCount ?? tag.taskCount ?? 0;
    const message = n === 0 ? t('tagEditor.deleteNone') : n === 1 ? t('tagEditor.deleteOne') : t('tagEditor.deleteMany', { n });
    if (await confirmDialog({ title: t('tagEditor.deleteTitle', { name: tag.name }), message, confirmLabel: t('tagEditor.deleteConfirm'), danger: true })) {
      await run(del(`/tags/${tag.id}`).then(() => toast(t('tagEditor.deleted'))));
    }
  };

  return (
    <section className="card tag-editor">
      <div className="setting-row">
        <p className="muted small grow card-desc">
          {t('tagEditor.intro')} {t(canManage ? 'tagEditor.introAdmin' : 'tagEditor.introReadOnly')}
        </p>
        {canAdd && !adding && (
          <Button icon={<Plus size={15} />} onClick={() => (setNewColor(COLORS[list.length % COLORS.length]), setAdding(true))}>
            {t('tagEditor.new')}
          </Button>
        )}
      </div>
      {adding && (
        <div className="member-row tag-new-row">
          <LabelDot color={newColor} />
          <NameField initial="" tags={list} label={t('tagEditor.name')} onCancel={() => setAdding(false)} onSave={(name) => (setAdding(false), void run(post(`/workspaces/${wsId}/tags`, { name, color: newColor })))} />
          <Swatches value={newColor} onChange={setNewColor} />
          <Button variant="secondary" onClick={() => setAdding(false)}>
            {t('tagEditor.cancel')}
          </Button>
        </div>
      )}
      {list.length === 0 && !adding ? (
        <EmptyState icon={<TagIcon size={22} />} title={t('tagEditor.empty')} description={t(canAdd ? 'tagEditor.emptyHint' : 'tagEditor.emptyHintReadOnly')} />
      ) : (
        <div className="member-list">
          {list.map((tag) => (
            <div key={tag.id} className="member-row tag-row" data-tag={tag.name}>
              {canManage ? (
                <Dropdown buttonClass="btn-ghost icon-btn" placement="bottom-start" title={t('tagEditor.colourOf', { name: tag.name })} trigger={<LabelDot color={tag.color} />}>
                  {(close) => (
                    <div className="menu">
                      <Swatches value={tag.color} onChange={(color) => (close(), void run(patch(`/tags/${tag.id}`, { color })))} />
                    </div>
                  )}
                </Dropdown>
              ) : (
                <LabelDot color={tag.color} />
              )}
              {renaming === tag.id ? (
                <NameField
                  initial={tag.name}
                  tags={list}
                  exceptId={tag.id}
                  label={t('tagEditor.renameField', { name: tag.name })}
                  onCancel={() => setRenaming(null)}
                  onSave={(name) => (setRenaming(null), name !== tag.name && void run(patch(`/tags/${tag.id}`, { name })))}
                />
              ) : canManage ? (
                <button type="button" className="tag-name-btn grow truncate" title={t('tagEditor.rename', { name: tag.name })} aria-label={t('tagEditor.rename', { name: tag.name })} onClick={() => setRenaming(tag.id)}>
                  {tag.name}
                </button>
              ) : (
                <span className="grow truncate">{tag.name}</span>
              )}
              <span className="muted small tag-usage">{t(tagUsageKey(tag.taskCount), { n: tag.taskCount ?? 0 })}</span>
              {canManage && (
                <button type="button" className="btn-ghost icon-btn" title={t('tagEditor.delete', { name: tag.name })} aria-label={t('tagEditor.delete', { name: tag.name })} onClick={() => void remove(tag)}>
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
