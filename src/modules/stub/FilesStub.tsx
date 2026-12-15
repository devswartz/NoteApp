// Placeholder for `@suite-app/files-web` (plan F1) until that package is published. SWAP with the real
// module in src/modules/registry.ts.
import type { ModuleProps } from '../contract.ts';

export default function FilesStub({ workspaceId }: ModuleProps) {
  return (
    <div className="empty-page">
      <h2>Files</h2>
      <p className="muted">The Files module is not installed in this build yet (workspace {workspaceId}).</p>
    </div>
  );
}
