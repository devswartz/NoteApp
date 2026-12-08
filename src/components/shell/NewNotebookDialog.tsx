// "New notebook": a name plus a starting structure (notebookTemplates.ts).
// Open it from anywhere with openNewNotebook() or openNewNotebook({ workspaceId }); <NewNotebookHost /> is
// mounted once in the app shell. Creates the notebook, its sections and empty pages through the tree API, then
// opens the first page (where the Editor's page template picker takes over).
// Unified workspaces (decision 1): the notebook is created private to its creator, in the given workspace
// (a picker when you belong to several), and the Share dialog opens right away. Older servers: shared with
// the current workspace, as before.
import { useState } from 'react';
import { create } from 'zustand';
import { useNavigate } from 'react-router-dom';
import { patch, post, unifiedApi } from '../../api.ts';
import { defaultWorkspaceId, errorToast, loadUnifiedTree, useStore, useUnified } from '../../store.ts';
import { st } from '../../store/state.ts';
import { Button, Dialog, Input } from '../ui.tsx';
import { openShareDialog } from '../sharing/ShareDialog.tsx';
import type { Visibility } from '../../../shared/types.ts';
import '../sharing/grants.css';
import { NOTEBOOK_TEMPLATES, notebookTemplate, type NotebookTemplate } from './notebookTemplates.ts';
import { sidebar } from './sidebarState.ts';

const useNewNotebook = create<{ open: boolean; workspaceId: string | null }>(() => ({ open: false, workspaceId: null }));
/**
 * Opens the New notebook dialog, for `workspaceId` (unified: one "New notebook" per workspace group) or the
 * current workspace. Safe as an onClick handler (an event argument is ignored).
 */
export const openNewNotebook = (o?: { workspaceId?: string | null } | unknown) => {
  const ws = o && typeof o === 'object' && 'workspaceId' in o && typeof (o as { workspaceId?: unknown }).workspaceId === 'string' ? (o as { workspaceId: string }).workspaceId : null;
  useNewNotebook.setState({ open: true, workspaceId: ws });
};

/** Creates the notebook from a template; returns its id and the first page's id. */
export async function createNotebookFromTemplate(
  wsId: string,
  name: string,
  t: NotebookTemplate,
  visibility: Visibility = 'shared',
): Promise<{ notebookId: string; firstPage: string | null }> {
  const nb =
    visibility === 'private'
      ? await unifiedApi.createNotebook(wsId, { name, color: t.color, visibility })
      : await post<{ id: string; sectionId: string }>(`/workspaces/${wsId}/notebooks`, { name, color: t.color, visibility });
  let firstPage: string | null = null;
  for (const [i, sec] of t.sections.entries()) {
    let sectionId = nb.sectionId;
    if (i === 0) {
      if (sec.name !== 'General' || sec.color) await patch(`/sections/${sectionId}`, { name: sec.name, ...(sec.color ? { color: sec.color } : {}) });
    } else {
      sectionId = (await post<{ id: string }>(`/notebooks/${nb.id}/sections`, { name: sec.name, color: sec.color })).id;
    }
    for (const pg of sec.pages) {
      const { id } = await post<{ id: string }>(`/sections/${sectionId}/pages`, { title: pg.title });
      if (pg.icon) await patch(`/pages/${id}`, { icon: pg.icon });
      firstPage ??= id;
    }
  }
  sidebar.toggleNode(nb.id, false);
  return { notebookId: nb.id, firstPage };
}

export function NewNotebookHost() {
  const open = useNewNotebook((s) => s.open);
  if (!open) return null;
  return <NewNotebookDialog />;
}

function NewNotebookDialog() {
  const currentWs = useStore((s) => s.wsId);
  const asked = useNewNotebook((s) => s.workspaceId);
  const unified = useUnified((s) => s.unified) === true;
  // Workspaces where the user may create notebooks (viewers can't).
  const workspaces = useStore((s) => s.workspaces);
  const writable = workspaces.filter((w) => w.role !== 'viewer');
  const [wsId, setWsId] = useState<string>(() => {
    const ok = (id: string | null | undefined) => !!id && st().workspaces.some((w) => w.id === id && w.role !== 'viewer');
    if (ok(asked)) return asked!;
    if (ok(currentWs)) return currentWs!;
    const d = defaultWorkspaceId();
    return ok(d) ? d! : (currentWs ?? '');
  });
  const navigate = useNavigate();
  const [templateId, setTemplateId] = useState('blank');
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => useNewNotebook.setState({ open: false, workspaceId: null });
  const t = notebookTemplate(templateId);

  const choose = (id: string) => {
    setTemplateId(id);
    // Suggest the template's name until the user types their own.
    if (!touched) setName(notebookTemplate(id).notebookName);
  };

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const nbName = name.trim();
      const { notebookId, firstPage } = await createNotebookFromTemplate(wsId, nbName, t, unified ? 'private' : 'shared');
      close();
      if (firstPage) navigate(`/w/${wsId}/p/${firstPage}`);
      if (unified) {
        if (useUnified.getState().treeLoaded) void loadUnifiedTree().catch(() => {});
        // Decision 1: private to you, and the Share step right away.
        openShareDialog(notebookId, { fresh: true, name: nbName });
      }
    } catch (e) {
      errorToast(e);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title="New notebook"
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={!name.trim()} loading={busy}>
            Create
          </Button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Input
          label="Name"
          value={name}
          placeholder="e.g. Projects"
          autoFocus
          onChange={(e) => {
            setName(e.target.value);
            setTouched(true);
          }}
        />
        {unified && writable.length > 1 && (
          <label className="field nb-new-ws">
            <span className="field-label">Workspace</span>
            <select className="input" value={wsId} onChange={(e) => setWsId(e.target.value)}>
              {writable.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="field">
          <span className="field-label" id="nb-template-label">
            Start with
          </span>
          <div className="nb-templates" role="radiogroup" aria-labelledby="nb-template-label">
            {NOTEBOOK_TEMPLATES.map((x) => (
              <button
                key={x.id}
                type="button"
                role="radio"
                aria-checked={x.id === templateId}
                className={`nb-template ${x.id === templateId ? 'is-active' : ''}`}
                onClick={() => choose(x.id)}
              >
                <span className="nb-template-icon" aria-hidden="true">
                  {x.icon}
                </span>
                <span className="nb-template-name">{x.name}</span>
                <span className="nb-template-desc">{x.description}</span>
              </button>
            ))}
          </div>
          {t.id !== 'blank' && (
            <p className="field-hint">
              Creates {t.sections.map((s) => s.name).join(', ')}. Each page offers page templates when you open it.
            </p>
          )}
        </div>
        {unified && <p className="field-hint">Only you can open it until you share it: you choose who next.</p>}
      </form>
    </Dialog>
  );
}
