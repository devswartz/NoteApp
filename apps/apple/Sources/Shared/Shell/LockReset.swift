import NotiveloCore
import SwiftUI

/// "Forgot it?" on Settings > Security > Locked notes (src/components/LockedNotes.tsx `reset`): the sign-in password asks the
/// server to email a 6-digit code, then the code and a new locked pages password set it. Nothing is unlocked by it.
struct LockResetCard: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var sent = false
    @State private var login = ""
    @State private var code = ""
    @State private var first = ""
    @State private var again = ""
    @State private var error: String?
    @State private var busy = false
    @FocusState private var f1: Bool
    @FocusState private var f2: Bool
    @FocusState private var f3: Bool
    @FocusState private var f4: Bool

    private var email: String { session.user?.email ?? "your email" }

    private var ready: Bool {
        if busy { return false }
        if !sent { return !login.isEmpty }
        let n = first.utf8.count
        return !code.trimmingCharacters(in: .whitespaces).isEmpty && n >= 6 && n <= 72 && first == again
    }

    var body: some View {
        DialogCard(title: sent ? "Enter the code" : "Reset locked pages password",
                   description: sent ? "Sent to \(email). It works for 15 minutes."
                       : "We\u{2019}ll email a code to \(email). Resetting sets a new password; it doesn\u{2019}t unlock anything by itself.",
                   width: width, close: { shell.sheet = nil }, hasBody: true) {
            VStack(alignment: .leading, spacing: 10) {
                if sent {
                    DialogField(label: "6-digit code", placeholder: "", text: $code, focused: $f2) { f3 = true }
                    DialogField(label: "New password", placeholder: "", text: $first, secure: true, focused: $f3) { f4 = true }
                    DialogField(label: "Repeat new password", placeholder: "", text: $again, secure: true, focused: $f4) { if ready { send() } }
                    if !again.isEmpty && first != again { SheetNote(text: "The two passwords differ.") }
                } else {
                    DialogField(label: "Your sign-in password", placeholder: "", text: $login, secure: true, focused: $f1) { if ready { send() } }
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            DialogButton(title: sent ? "Reset password" : "Email me a code", style: .primary, enabled: ready) { send() }
        }
        .onAppear { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { f1 = true } }
    }

    private func send() {
        guard ready else { return }
        busy = true
        error = nil
        if !sent {
            session.call({ try $0.startLockedNotesReset(accountPassword: login) }) { result in
                busy = false
                switch result {
                case .success: sent = true; DispatchQueue.main.async { f2 = true }
                case let .failure(e): if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
                }
            }
        } else {
            let c = code.trimmingCharacters(in: .whitespaces)
            session.call({ try $0.finishLockedNotesReset(code: c, newPassword: first) }) { result in
                busy = false
                switch result {
                case .success:
                    #if os(iOS)
                    DeviceUnlock.forget(account: session.serverURL)
                    #endif
                    session.loadLockStatus()
                    shell.sheet = nil
                    shell.say("Locked pages password reset. Unlock with the new one.")
                case let .failure(e): if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
                }
            }
        }
    }
}
