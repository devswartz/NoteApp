package com.notivelo.app.ui.workspace

import android.content.Intent
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import java.io.File

/** What the Backup and import card says (`Settings.tsx`): owners and admins can export, anyone can import. */
internal object BackupText {
    fun description(canExport: Boolean) =
        if (canExport) "Export downloads a .zip with every page as Markdown, all tasks, attachments and a full backup. Import creates a new workspace from such a .zip."
        else "Import creates a new workspace from an exported .zip."

    fun exportLabel(busy: Boolean) = if (busy) "Preparing…" else "Export workspace"
    fun importLabel(busy: Boolean) = if (busy) "Importing…" else "Import from export…"
}

/** Workspace settings > General > Backup and import (`WorkspaceData`): Export workspace (shared as a .zip) and Import from export… (a picked .zip becomes a new workspace). */
@Composable
internal fun BackupCard(state: AppState, actions: ShellActions) {
    val ws = state.workspace ?: return
    val admin = state.account.workspace
    val context = LocalContext.current
    val canExport = WorkspaceRules.canRename(ws.role)
    // The zip is ready: write it to the cache and hand it to the system's share sheet, then let it go.
    LaunchedEffect(admin.exportFile) {
        val f = admin.exportFile ?: return@LaunchedEffect
        try {
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val file = File(dir, f.name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "workspace.zip" })
            file.writeBytes(f.bytes)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType("application/zip")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, "Export workspace").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            // Nothing to share with; the user can ask again.
        }
        actions.account.clearWorkspaceExport()
    }
    // The look shots have no activity to hand a file picker out; the button is then inert.
    val pick: () -> Unit = if (LocalActivityResultRegistryOwner.current == null) {
        val inert: () -> Unit = {}
        inert
    } else {
        val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            val bytes = try {
                context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            } catch (e: Exception) {
                null
            }
            if (bytes != null) actions.account.importWorkspaceData(bytes)
        }
        val open: () -> Unit = { picker.launch("application/zip") }
        open
    }
    val busy = admin.data != null
    SettingsCard(title = "Backup and import", description = BackupText.description(canExport)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (canExport) {
                SettingsButton(BackupText.exportLabel(admin.data == "export"), { actions.account.exportWorkspaceData(ws.id) }, icon = Ic.download, enabled = !busy)
            }
            SettingsButton(BackupText.importLabel(admin.data == "import"), pick, icon = Ic.upload, enabled = !busy)
        }
    }
}
