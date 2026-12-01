import NotiveloCore
import SwiftUI
import UniformTypeIdentifiers

/// (Shown in the `workspace-settings` look state.)
/// Settings > Workspace > "Backup and import" (src/components/WorkspaceData.tsx `WorkspaceData`): Export workspace (owners and
/// admins) saves a .zip with every page as Markdown, the tasks, attachments and a full backup (core `exportWorkspace`; the
/// share sheet on iPad and iPhone, the save panel on the Mac); "Import from export…" makes a new workspace from such a .zip
/// (core `importWorkspace`; the server takes 100 MB, three an hour) and opens it. The server's own words answer a refusal.
struct WorkspaceBackupCard: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let admin: Bool
    @State private var busy: Kind?
    @State private var picking = false
    let theme = Theme.shared

    private enum Kind { case export, importing }

    var body: some View {
        SettingsCard(title: "Backup and import", detail: admin
            ? "Export downloads a .zip with every page as Markdown, all tasks, attachments and a full backup. Import creates a new workspace from such a .zip."
            : "Import creates a new workspace from an exported .zip.") {
            HStack(spacing: 10) {
                if admin { button("Export workspace", icon: "download", running: busy == .export) { export() } }
                button("Import from export…", icon: "upload", running: busy == .importing) { pick() }
                Spacer(minLength: 0)
            }
        }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.zip]) { result in
            if case let .success(url) = result { upload(url) }
        }
    }

    private func button(_ title: String, icon: String, running: Bool, action: @escaping () -> Void) -> some View {
        let p = theme.chrome
        return Button(action: action) {
            HStack(spacing: 6) {
                Icon(icon, 15, p.text.color)
                Text(running ? "Working…" : title).font(.web(14, 500)).foregroundStyle(p.text.color)
            }
            .padding(.horizontal, 12).frame(height: 32)
            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(busy != nil)
        .opacity(busy != nil ? 0.5 : 1)
    }

    private func export() {
        guard busy == nil, let ws = session.workspaceId else { return }
        if session.preview { shell.notYet("Exporting a workspace"); return }
        busy = .export
        session.call({ try $0.exportWorkspace(workspaceId: ws) }) { result in
            busy = nil
            switch result {
            case let .success(file): FileExport.save(data: file.bytes, filename: file.filename)
            case let .failure(e): if let message = SettingsMessage.text(e) { shell.say(message) }
            }
        }
    }

    private func pick() {
        if session.preview { shell.notYet("Importing a workspace"); return }
        picking = true
    }

    private func upload(_ url: URL) {
        guard busy == nil else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe), !data.isEmpty else {
            shell.say("That file couldn’t be read.")
            return
        }
        guard data.count <= 100 * 1024 * 1024 else {
            shell.say("That file is larger than 100 MB.")
            return
        }
        busy = .importing
        session.call({ try $0.importWorkspace(zip: data) }) { result in
            busy = nil
            switch result {
            case let .success(made):
                shell.say("Imported as “\(made.name)”")
                shell.route = .notes
                session.createdWorkspace(made.workspaceId)
            case let .failure(e): if let message = SettingsMessage.text(e) { shell.say(message) }
            }
        }
    }
}
