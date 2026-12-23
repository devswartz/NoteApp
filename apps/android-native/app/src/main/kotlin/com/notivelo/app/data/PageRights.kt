package com.notivelo.app.data

/**
 * Whether you can edit a page, as the server answers it (`pageAccessUnlocked` in server/data/access/core.ts, the web's `canEdit`):
 * with access to its notebook, that access alone decides (an editing share of the page does not raise a View-only notebook);
 * a page only shared with you goes by the share, which the server has already limited by your role in its workspace.
 */
object PageRights {
    /**
     * [inTree]: the page is in a notebook you can open; [notebookEditable]: you can edit that notebook, in its own workspace;
     * [shareCanEdit]: the page's "Shared with me" entry, null when there is none.
     */
    fun canEdit(inTree: Boolean, notebookEditable: Boolean, shareCanEdit: Boolean?): Boolean =
        if (inTree) notebookEditable else shareCanEdit == true
}
