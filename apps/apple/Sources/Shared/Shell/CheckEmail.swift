import NotiveloCore
import SwiftUI

/// "Check your email" (src/pages/CheckEmail.tsx): shown instead of the app to a signed-in person whose address isn't
/// confirmed yet (the server refuses everything else with 403 `email_unverified`). The email has a 6-digit code (typed
/// here: POST /auth/verify-code) and a link. "I've verified, continue" asks the server again; "Resend email" sends a new
/// code and link (then waits a minute, as the web does); "Sign out" is for a wrong address. With an invite link kept from
/// the invite email (`KeptInvite` with its proof), the address is confirmed and the workspace joined in one step.
struct CheckEmailScreen: View {
    @Environment(SessionModel.self) private var session
    @State private var checking = false
    @State private var info: String?
    @State private var error: String?
    @State private var sending = false
    @State private var cooldown = 0
    @State private var code = ""
    @State private var confirming = false
    @FocusState private var codeFocused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        ZStack {
            p.bgSubtle.color
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 10) {
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(PlatformColor(hex: 0x5B5BD6).color)
                            .frame(width: 34, height: 34)
                            .overlay(
                                RoundedRectangle(cornerRadius: 3, style: .continuous).fill(Color.white).frame(width: 16, height: 16)
                                    .overlay(Icon("check", 12, PlatformColor(hex: 0x5B5BD6).color))
                            )
                            .shadowSm(p)
                        Text("Notivelo").font(.web(17, 700)).foregroundStyle(p.text.color)
                    }
                    Text("Check your email").font(.web(22, 700)).tracking(-0.44).foregroundStyle(p.text.color).padding(.top, 20)
                    Text(sentText).font(.web(13.5)).foregroundStyle(p.textMuted.color).lineSpacing(3).padding(.top, 4)
                    codeField(p)
                    if let info {
                        Text(info).font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.top, 14)
                    }
                    if let error {
                        Text(error).font(.web(13)).foregroundStyle(p.danger.color).padding(.top, 14)
                    }
                    confirmButton(p)
                    Button {
                        guard !checking else { return }
                        checking = true
                        info = nil
                        error = nil
                        session.recheckEmail { message in
                            checking = false
                            info = message
                        }
                    } label: {
                        Text(checking ? "Checking…" : "I’ve verified, continue").font(.web(15, 500)).foregroundStyle(p.text.color)
                            .frame(maxWidth: .infinity).frame(height: 40)
                            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    }
                    .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                    .disabled(checking)
                    .padding(.top, 10)
                    resendButton(p)
                    Text(L10n.checkEmailCodeHint).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.top, 20)
                    HStack(spacing: 4) {
                        Text("Wrong address?").foregroundStyle(p.textMuted.color)
                        Button { session.signOut() } label: { Text("Sign out").font(.web(12.5, 500)).foregroundStyle(p.accent.color) }
                            .buttonStyle(.plain)
                    }
                    .font(.web(12.5))
                    .frame(maxWidth: .infinity)
                    .padding(.top, 4)
                }
                .padding(32)
                .frame(maxWidth: 400)
                .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.border.color, lineWidth: 1))
                .shadowMd(p)
                .padding(.vertical, 24).padding(.horizontal, 16)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .onAppear { confirmWithInvite() }
        .task(id: cooldown) {
            guard cooldown > 0 else { return }
            try? await _Concurrency.Task.sleep(nanoseconds: 1_000_000_000)
            if !_Concurrency.Task.isCancelled { cooldown -= 1 }
        }
    }

    /// "We sent a 6-digit code and a link to <address>. …", the address in bold.
    private var sentText: AttributedString {
        let email = session.user?.email ?? ""
        var s = AttributedString(L10n.checkEmailSent(email: email, appName: "Notivelo"))
        if !email.isEmpty, let r = s.range(of: email) { s[r].inlinePresentationIntent = .stronglyEmphasized }
        return s
    }

    /// The 6-digit code from the email: digits only (a pasted "123 456" keeps its digits), Return confirms.
    private func codeField(_ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.checkEmailCodeLabel).font(.web(13, 500)).foregroundStyle(p.text.color)
            TextField("123456", text: $code)
                .textFieldStyle(.plain)
                .oneTimeCodeKeyboard()
                .autocorrectionDisabled()
                .focused($codeFocused)
                .font(.web(18, 600)).monospacedDigit().tracking(2)
                .foregroundStyle(p.text.color)
                .tint(p.text.color)
                .padding(.horizontal, 10)
                .frame(height: 44)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                .onChange(of: code) { _, value in
                    let digits = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                    if digits != value { code = digits }
                }
                .onSubmit { confirm() }
                .disabled(confirming)
        }
        .padding(.top, 20)
        .onAppear { codeFocused = true }
    }

    /// "Confirm" (primary): POST /auth/verify-code, then the session is asked again and the app takes over.
    private func confirmButton(_ p: Palette) -> some View {
        let ready = code.count == 6 && !confirming
        return Button { confirm() } label: {
            Text(confirming ? L10n.checkEmailConfirming : L10n.checkEmailConfirm).font(.web(15, 500)).foregroundStyle(.white)
                .frame(maxWidth: .infinity).frame(height: 40)
                .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 8, pressed: Color.black.opacity(0.1)))
        .disabled(!ready)
        .opacity(ready || confirming ? 1 : 0.5)
        .padding(.top, 14)
    }

    private func confirm() {
        guard code.count == 6, !confirming else { return }
        confirming = true
        error = nil
        info = nil
        let typed = code
        session.call({ try $0.verifyEmailCode(code: typed) }) { result in
            switch result {
            case .success:
                session.recheckEmail { message in
                    confirming = false
                    if let message { error = message }
                }
            case let .failure(e):
                confirming = false
                if e is CancellationError { return }
                // Used up or expired: a new email is needed, so the field empties.
                if case let .Server(_, _, serverCode)? = e as? CoreError, serverCode == "code_too_many" || serverCode == "code_expired" { code = "" }
                error = SettingsMessage.text(e)
            }
        }
    }

    /// Opened with the emailed invite link kept (its proof): confirm and join without the confirmation email.
    private func confirmWithInvite() {
        // A link that can't confirm this address changes nothing (as on the web): the code and link still work.
        let started = session.confirmWithInvite { _ in info = nil }
        if started { info = L10n.checkEmailJoining }
    }

    /// "Resend email" (secondary button): a new link; "Resend email (42s)" while it waits.
    private func resendButton(_ p: Palette) -> some View {
        Button { resend() } label: {
            Text(cooldown > 0 ? "Resend email (\(cooldown)s)" : (sending ? "Sending…" : "Resend email"))
                .font(.web(15, 500)).foregroundStyle(p.text.color)
                .frame(maxWidth: .infinity).frame(height: 40)
                .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
        .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
        .disabled(sending || cooldown > 0)
        .opacity(sending || cooldown > 0 ? 0.5 : 1)
        .padding(.top, 10)
    }

    private func resend() {
        sending = true
        error = nil
        info = nil
        session.call({ try $0.resendVerification() }) { result in
            sending = false
            switch result {
            case let .success(alreadyVerified):
                if alreadyVerified {
                    // Confirmed meanwhile: ask again, and the app takes over.
                    session.recheckEmail { message in info = message }
                } else {
                    info = L10n.checkEmailResent(email: session.user?.email ?? "")
                    code = ""
                    cooldown = Self.cooldownSeconds
                }
            case let .failure(e):
                if case let .Server(status, _, _)? = e as? CoreError, status == 429 { cooldown = Self.cooldownSeconds }
                error = SettingsMessage.text(e)
            }
        }
    }

    private static let cooldownSeconds = 60
}
