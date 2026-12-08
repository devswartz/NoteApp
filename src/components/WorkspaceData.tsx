// Export this workspace as a zip (owners/admins) or import one as a new workspace; and
// "Export my data" for anyone.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Upload } from 'lucide-react';
import { api, download } from '../api.ts';
import { errorToast, loadUnifiedTree, loadWorkspaces, toast } from '../store.ts';
import { platform } from '../platform/index.ts';
import { Button } from './ui.tsx';

export function WorkspaceData({ wsId, canExport }: { wsId: string; canExport: boolean }) {
  const [busy, setBusy] = useState<'export' | null>(null);

  const doExport = async () => {
    setBusy('export');
    try {
      const { blob, filename } = await download(`/workspaces/${wsId}/export`);
      await platform.saveFile(filename ?? 'workspace.zip', blob);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="row wrap gap-10 data-actions">
      {canExport && (
        <Button icon={<Download size={15} />} loading={busy === 'export'} disabled={!!busy} onClick={() => void doExport()}>
          Export workspace
        </Button>
      )}
      <ImportWorkspaceButton disabled={!!busy} />
    </div>
  );
}

/** "Import from export…": a workspace .zip becomes a new workspace, then its page in Settings → Workspaces opens. */
export function ImportWorkspaceButton({ disabled }: { disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const doImport = async () => {
    const [file] = await platform.pickFiles({ accept: '.zip,application/zip' });
    if (!file) return;
    setBusy(true);
    try {
      const r = await api<{ workspaceId: string; name: string }>('/workspaces/import', {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': 'application/zip' },
      });
      await loadWorkspaces();
      void loadUnifiedTree().catch(() => {});
      toast(`Imported as “${r.name}”`);
      navigate(`/w/${r.workspaceId}/settings?scope=workspaces&ws=${r.workspaceId}`);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button icon={<Upload size={15} />} loading={busy} disabled={busy || disabled} onClick={() => void doImport()}>
      Import from export…
    </Button>
  );
}

/** "Export my data" (Settings → Profile): a zip of everything the signed-in person can see (server/userExport.ts). */
export function ExportMyData() {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const { blob, filename } = await download('/me/export');
      await platform.saveFile(filename ?? 'my-data.zip', blob);
    } catch (e) {
      errorToast(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="setting-row">
      <div className="grow">
        <div className="setting-title">Export my data</div>
        <div className="muted small">
          A .zip with your profile, every page you can open (as Markdown), files you uploaded, your tasks, your comments and your notification settings.
        </div>
      </div>
      <Button icon={<Download size={15} />} loading={busy} disabled={busy} onClick={() => void run()}>
        Export my data
      </Button>
    </div>
  );
}
