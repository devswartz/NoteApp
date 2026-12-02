package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.SettingsState
import com.notivelo.app.ui.settings.AccountController
import kotlinx.coroutines.flow.update

/** The workspace screens' shared state: a call in flight, the server's refusal to show in the dialog, and how many calls went through (a dialog closes when it moves). */
@Immutable
data class WorkspaceAdminState(val busy: Boolean = false, val error: String? = null, val done: Int = 0, /** The New workspace dialog is open. */ val creating: Boolean = false, /** Backup and import: "export" or "import" while one runs, and the zip an export made (to share, then clear). */ val data: String? = null, val exportFile: com.notivelo.app.ui.settings.ExportFile? = null)

/** What the signed-in person may do in a workspace, by role. */
object WorkspaceRules {
    fun canRename(role: String?) = role == "owner" || role == "admin"
    fun canDelete(role: String?) = role == "owner"

    /** 1 to 100 characters once trimmed (the server's rule). */
    fun nameOk(name: String) = name.trim().length in 1..100

    /** The delete dialog asks for the workspace's name; this is the check (the web's `typed !== ws.name`). */
    fun confirmsDelete(typed: String, workspaceName: String) = typed == workspaceName

    fun renameChanges(current: String, typed: String) = nameOk(typed) && typed.trim() != current
}

/** Create, rename, delete and leave a workspace, and opening the workspace's settings; the controller's overrides call these. */
internal class WorkspaceCalls(private val c: AccountController, private val onWorkspaces: (select: String?) -> Unit) {
    private fun admin(f: (WorkspaceAdminState) -> WorkspaceAdminState) = c.update { it.copy(workspace = f(it.workspace)) }

    fun openSettings(section: SettingsSection) {
        c.state.update { it.copy(settings = SettingsState(section = section, workspace = true), membersScreen = null, taskDetailId = null, search = null) }
    }

    /** One write: marks the state busy, runs [call] off the main thread, then [done]; a refusal shows in the dialog. */
    private fun write(what: String, call: () -> Unit, done: () -> Unit) {
        if (c.state.value.account.workspace.busy) return
        admin { it.copy(busy = true, error = null) }
        c.run(
            what, call,
            onError = { e ->
                if (e is BackendError.SignedOut) c.fail(e, what)
                else admin { it.copy(busy = false, error = c.messageOf(e, what)) }
            },
        ) {
            admin { it.copy(busy = false, error = null, done = it.done + 1) }
            done()
        }
    }

    fun exportData(workspaceId: String) {
        if (c.state.value.account.workspace.data != null) return
        admin { it.copy(data = "export") }
        c.run(
            "Could not export the workspace.",
            { c.backend.exportWorkspace(workspaceId) },
            onError = { e ->
                admin { it.copy(data = null) }
                c.fail(e, "Could not export the workspace.")
            },
        ) { f ->
            admin { it.copy(data = null, exportFile = com.notivelo.app.ui.settings.ExportFile(f.filename, f.bytes)) }
        }
    }

    fun clearExport() {
        admin { it.copy(exportFile = null) }
    }

    /** Makes a new workspace from an export zip, then reads the workspace list and opens the new one. */
    fun importData(zip: ByteArray) {
        if (c.state.value.account.workspace.data != null) return
        admin { it.copy(data = "import") }
        c.run(
            "Could not import the workspace.",
            { c.backend.importWorkspace(zip) },
            onError = { e ->
                admin { it.copy(data = null) }
                c.fail(e, "Could not import the workspace.")
            },
        ) { r ->
            admin { it.copy(data = null) }
            c.state.update { it.copy(settings = null, notice = "Imported as “${r.name}”") }
            onWorkspaces(r.workspaceId)
        }
    }

    fun newDialog(open: Boolean) {
        admin { it.copy(creating = open, error = null) }
    }

    fun create(name: String) {
        val n = name.trim()
        if (!WorkspaceRules.nameOk(n)) return
        var id: String? = null
        write("Could not create the workspace.", { id = c.backend.createWorkspace(n) }) {
            admin { it.copy(creating = false) }
            c.state.update { it.copy(settings = null, notice = "Created “$n”") }
            onWorkspaces(id)
        }
    }

    fun rename(workspaceId: String, name: String) {
        val n = name.trim()
        if (!WorkspaceRules.nameOk(n)) return
        write("Could not rename the workspace.", { c.backend.renameWorkspace(workspaceId, n) }) {
            c.state.update { it.copy(notice = "Workspace renamed") }
            onWorkspaces(null)
        }
    }

    /** The open page belongs to the workspace that goes: close it first (the core ends its live page with no access). */
    private fun leaveCurrent(workspaceId: String) {
        c.state.update { if (it.workspaceId == workspaceId) it.copy(pageId = null, sectionId = null, taskDetailId = null) else it }
    }

    fun delete(workspaceId: String) {
        leaveCurrent(workspaceId)
        write("Could not delete the workspace.", { c.backend.deleteWorkspace(workspaceId) }) {
            c.state.update { it.copy(settings = null, notice = "Workspace deleted") }
            onWorkspaces(null)
        }
    }

    fun leave(workspaceId: String) {
        val name = c.state.value.workspaces.firstOrNull { it.id == workspaceId }?.name
        leaveCurrent(workspaceId)
        write("Could not leave the workspace.", { c.backend.leaveWorkspace(workspaceId) }) {
            c.state.update { it.copy(settings = null, notice = if (name != null) "You left “$name”" else "You left the workspace") }
            onWorkspaces(null)
        }
    }
}
