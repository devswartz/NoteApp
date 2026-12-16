// Settings → General → Import from Evernote: pick .enex files, upload them in chunks, watch the import.
// Started from here or from the Notes ribbon (Import → Evernote): the upload runs in this module, not in a component,
// so it keeps going when the ribbon's menu closes and Settings opens. Server side: server/evernote.ts.
import { useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { FileUp } from 'lucide-react';
import { api, get, post } from '../api.ts';
import { errorToast } from '../store.ts';
import { platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { Button } from './ui.tsx';

interface Job {
  id: string;
  status: 'running' | 'done' | 'partial' | 'cancelled' | 'failed';
  incomplete: boolean;
  workspaceId: string;
  notebooks: { total: number; done: number };
  pages: { total: number; done: number };
  images: number;
  attachments: number;
  tasks: number;
  imported: { id: string; name: string }[];
  warnings: string[];
  error: string | null;
  files: { name: string; size: number; received: number; done: boolean }[];
  bytes: { total: number; uploaded: number; processed: number };
}

/** One upload request (the server takes up to 8 MB). */
const CHUNK = 4 * 1024 * 1024;

// ───────── The running import (module state) ─────────

let current: Job | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const set = (j: Job | null) => {
  current = j;
  emit();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Whether job `id` is still the current one and still running (a function, so TypeScript doesn't keep an earlier narrowing of `current`). */
const stillRunning = (id: string) => current?.id === id && current.status === 'running';

/** Let the user choose .enex files (several at once). */
export function pickEnexFiles(): Promise<File[]> {
  return platform.pickFiles({ accept: '.enex', multiple: true });
}

/** Start importing `files` into a workspace: creates the job, uploads the files one after another, polls until done. */
export async function startEvernoteImport(wsId: string, files: File[]): Promise<void> {
  if (!files.length) return;
  if (current?.status === 'running') throw new Error(t('import.evernote.alreadyRunning'));
  const job = await post<Job>('/import/evernote', { workspaceId: wsId, files: files.map((f) => ({ name: f.name, size: f.size })) });
  set(job);
  let polling = true;
  const poll = () => {
    if (!polling || current?.id !== job.id) return;
    get<Job>(`/import/evernote/jobs/${job.id}`)
      .then((j) => {
        if (current?.id === job.id) set(j);
        if (j.status === 'running') setTimeout(poll, 1000);
        else polling = false;
      })
      .catch((e) => {
        polling = false;
        errorToast(e);
      });
  };
  setTimeout(poll, 1000);
  try {
    for (let n = 0; n < files.length; n++) {
      const f = files[n];
      for (let offset = 0; offset < f.size; offset += CHUNK) {
        if (!stillRunning(job.id)) return;
        const end = Math.min(f.size, offset + CHUNK);
        const j = await api<Job>(`/import/evernote/jobs/${job.id}/files/${n}?offset=${offset}${end === f.size ? '&last=1' : ''}`, {
          method: 'POST',
          body: f.slice(offset, end),
          headers: { 'Content-Type': 'application/octet-stream' },
        });
        if (current?.id === job.id) set(j);
      }
    }
  } catch (e) {
    // The server ends the import with what it has (the upload stops); show why.
    errorToast(e);
  }
}

/** Stop job `id`: what is imported so far stays. */
export function cancelEvernoteImport(id: string): void {
  post<Job>(`/import/evernote/jobs/${id}/cancel`).then(set).catch(errorToast);
}

/** The running or last import (null when none, or after "Import more"). */
export function useEvernoteJob(): Job | null {
  return useSyncExternalStore(subscribe, () => current);
}

// ───────── Settings card ─────────

const COL = { display: 'flex', flexDirection: 'column', gap: 10 } as const;
const mb = (n: number) => Math.max(0.1, Math.round(n / 1024 / 102.4) / 10);

export function EvernoteImport({ wsId }: { wsId: string }) {
  const job = useEvernoteJob();

  const choose = async () => {
    try {
      const files = await pickEnexFiles();
      await startEvernoteImport(wsId, files);
    } catch (e) {
      errorToast(e);
    }
  };

  const limitations = (
    <ul className="muted small">
      <li>{t('import.evernote.limitNotebook')}</li>
      <li>{t('import.evernote.limitTags')}</li>
      <li>{t('import.evernote.limitEncrypted')}</li>
      <li>{t('import.evernote.limitSize')}</li>
    </ul>
  );

  if (job && job.workspaceId === wsId) {
    const uploading = job.bytes.uploaded < job.bytes.total;
    const pct = job.bytes.total ? Math.round(((job.bytes.uploaded + job.bytes.processed) / (2 * job.bytes.total)) * 100) : 0;
    const counts = { pages: job.pages.done, images: job.images, attachments: job.attachments, tasks: job.tasks };
    return (
      <div style={COL} aria-live="polite">
        {job.status === 'running' && (
          <>
            <progress max={100} value={pct} aria-label={t('import.evernote.progress')} style={{ width: '100%' }} />
            <p className="small">
              {uploading
                ? t('import.evernote.uploading', { done: mb(job.bytes.uploaded), total: mb(job.bytes.total) })
                : t('import.evernote.importing', { done: job.notebooks.done, total: job.notebooks.total })}{' '}
              {t('import.evernote.counts', counts)}
            </p>
            <div>
              <Button onClick={() => cancelEvernoteImport(job.id)}>{t('import.evernote.cancel')}</Button>
            </div>
          </>
        )}
        {job.status !== 'running' && (
          <p className="small">
            {job.status === 'done' ? t('import.evernote.imported', counts) : t('import.evernote.soFar', counts)}{' '}
            {job.imported.map((n, i) => (
              <span key={n.id}>
                {i > 0 && ', '}
                <strong>{n.name}</strong>
              </span>
            ))}
            {job.imported.length ? ` ${t('import.evernote.privateNotebooks')} ` : ' '}
            <Link to={`/w/${wsId}/notes`}>{t('import.evernote.openNotes')}</Link> · <Link to={`/w/${wsId}/tasks/today`}>{t('import.evernote.openTasks')}</Link>
          </p>
        )}
        {job.status !== 'running' && job.status !== 'done' && (
          <p className="small" role="alert">
            {t('import.evernote.stopped', { reason: job.error ?? job.status })}
          </p>
        )}
        {job.warnings.length > 0 && (
          <details className="small">
            <summary>{t('import.evernote.skipped', { count: job.warnings.length })}</summary>
            <ul>
              {job.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        )}
        {job.status !== 'running' && (
          <div>
            <Button onClick={() => set(null)}>{t('import.evernote.more')}</Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={COL}>
      {limitations}
      <div>
        <Button icon={<FileUp size={15} />} disabled={job?.status === 'running'} onClick={() => void choose()}>
          {t('import.evernote.choose')}
        </Button>
      </div>
    </div>
  );
}
