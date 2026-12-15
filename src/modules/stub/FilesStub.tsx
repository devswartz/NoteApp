// Placeholder for `@suite-app/files-web` (plan F1) until that package is published. SWAP with the real
// module in src/modules/registry.ts.
import { t } from '../../i18n/index.ts';
import type { ModuleProps } from '@suite/contracts';

export default function FilesStub({ workspaceId }: ModuleProps) {
  return (
    <div className="empty-page">
      <h2>{t('modules.filesTitle')}</h2>
      <p className="muted">{t('modules.filesMissing', { workspaceId })}</p>
    </div>
  );
}
