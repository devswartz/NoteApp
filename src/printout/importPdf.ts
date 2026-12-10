// Import → PDF… (the Notes ribbon's Import, the section menu, the page menu and the command palette):
// pick a PDF, make a new page for it in the section, titled after the file, and open it; the page's
// canvas then inserts the PDF as a printout (insert.ts), at the top, with no text box above it.
import { post } from '../api.ts';
import { errorToast, toast, useStore } from '../store.ts';
import { platform } from '../platform/index.ts';
import { isPdf, setPendingPrintout } from './insert.ts';

/** "Form v2.final.pdf" → "Form v2.final": the file name without its extension. */
export const titleFromFileName = (name: string) => name.replace(/\.[^./\\]+$/, '').trim() || 'Untitled';

/** Pick a PDF and import it as a new page in `sectionId`; `open` navigates to the new page. */
export async function importPdfAsPage(sectionId: string | null | undefined, open: (pageId: string) => void): Promise<void> {
  if (!sectionId) return void toast('Create a notebook first');
  const [file] = (await platform.pickFiles({ accept: '.pdf,application/pdf', multiple: false })).filter(isPdf);
  if (!file) return;
  const title = titleFromFileName(file.name);
  try {
    const { id } = await post<{ id: string }>(`/sections/${sectionId}/pages`, { title });
    const user = useStore.getState().user;
    // Show it in the tree at once (the live event refreshes it with the real values).
    useStore.setState((s) =>
      s.tree.pages.some((p) => p.id === id)
        ? s
        : { tree: { ...s.tree, pages: [...s.tree.pages, { id, sectionId, title, icon: null, kind: 'canvas', position: 1e9, updatedAt: new Date().toISOString(), updatedBy: user?.id ?? null }] } },
    );
    setPendingPrintout(id, file);
    open(id);
  } catch (e) {
    errorToast(e);
  }
}
