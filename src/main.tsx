import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { initPlatform, installExternalLinkHandler } from './platform/index.ts';
import { ErrorBoundary, installGlobalErrorHandlers } from './components/ErrorBoundary.tsx';
import { installErrorReporting } from './lib/errorReporting.ts';
import { installFileLinkRetry } from './lib/fileLinkRetry.ts';
import { initDirection } from './lib/direction.ts';
import './styles.css';
import './styles/accents.css'; // after styles.css: replaces its default (blue) accent

installErrorReporting(); // before anything else can fail; reports go to POST /api/client-errors
initDirection(); // RTL spike: <html dir> from ?dir=rtl (src/lib/direction.ts)

void initPlatform().then(() => {
  installExternalLinkHandler();
  installGlobalErrorHandlers();
  installFileLinkRetry();
  createRoot(document.getElementById('root')!).render(
    <ErrorBoundary page>
      <App />
    </ErrorBoundary>,
  );
});
