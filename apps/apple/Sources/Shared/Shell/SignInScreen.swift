import AuthenticationServices
import SwiftUI

/// Sign in (src/pages/Login.tsx, LOOK.md 4.13): a card on `--bg-subtle` with an accent glow.
/// Below the card, the version line (press and hold 1.5 s to switch to staging).
struct SignInScreen: View {
    @Environment(SessionModel.self) private var session
    @Environment(\.openURL) private var openURL
    /// ASWebAuthenticationSession, for "Sign in with <core>".
    @Environment(\.webAuthenticationSession) private var webAuth
    @State var email = ""
    @State var password = ""
    /// "Create an account" (Login.tsx's register mode): a name as well, the server confirms the address by email.
    @State var registerMode = false
    @State var name = ""
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        GeometryReader { g in
            ZStack {
                p.bgSubtle.color
                Rectangle()
                    .fill(RadialGradient(colors: [p.accentSoft.color, p.accentSoft.withAlphaComponent(0).color], center: .center, startRadius: 0, endRadius: 600))
                    .frame(width: 1200, height: 1200)
                    .scaleEffect(x: 1, y: 0.5)
                    .position(x: g.size.width / 2, y: -0.1 * g.size.height)
                ScrollView {
                    VStack(spacing: 16) {
                        card(p)
                        footer(p)
                    }
                    .padding(.vertical, 24).padding(.horizontal, 16)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: g.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        // From an invite link (InvitePage.tsx's sign-up): most invitees have no account yet, so "Create an account" opens
        // with the invited address filled in (they can still switch to sign-in).
        .onChange(of: session.pendingInvite?.email, initial: true) { _, invited in
            guard let invited, !invited.isEmpty, email.isEmpty || email == invited else { return }
            email = invited
            registerMode = true
        }
    }

    private func card(_ p: Palette) -> some View {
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
            Text(registerMode ? "Create your account" : "Welcome back").font(.web(22, 700)).tracking(-0.44).foregroundStyle(p.text.color).padding(.top, 20)
            Text("Notes and tasks, connected — for you and your team.").font(.web(13.5)).lineLimit(1).minimumScaleFactor(0.85).foregroundStyle(p.textMuted.color).padding(.top, 4)
            if session.phase == .restoring {
                Text("Signing in…").font(.web(14)).foregroundStyle(p.textMuted.color).padding(.vertical, 40)
            } else {
                if let coreName = session.coreSignInName, !registerMode {
                    coreButton(coreName, p).padding(.top, 24)
                    if session.passwordsAllowed {
                        Text(L10n.signInOrPassword).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                            .frame(maxWidth: .infinity).padding(.top, 12)
                    } else if let error = session.error {
                        Text(error).font(.web(13)).foregroundStyle(p.danger.color).padding(.top, 12)
                    }
                }
                if session.passwordsAllowed || registerMode {
                VStack(alignment: .leading, spacing: 14) {
                    if registerMode {
                        field("Name", p) {
                            TextField("", text: $name)
                                .textContentType(.name)
                                .autocorrectionDisabled()
                        }
                    }
                    field("Email", p) {
                        TextField("", text: $email)
                            .textContentType(.username)
                            .emailKeyboard()
                            .noAutocapitalization()
                            .autocorrectionDisabled()
                    }
                    field("Password", p) {
                        SecureField("", text: $password)
                            .textContentType(registerMode ? .newPassword : .password)
                            .onSubmit(signIn)
                    }
                    if !registerMode {
                        Button { open("/forgot") } label: {
                            Text("Forgot password?").font(.web(12.5, 500)).foregroundStyle(p.accent.color)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .disabled(session.busy)
                .padding(.top, 24).padding(.bottom, 18)
                if let error = session.error {
                    Text(error).font(.web(13)).foregroundStyle(p.danger.color).padding(.bottom, 12)
                }
                Button(action: signIn) {
                    Text(registerMode ? (session.busy ? "Creating…" : "Create account") : (session.busy ? "Signing in…" : "Sign in")).font(.web(15, 500)).foregroundStyle(.white)
                        .frame(maxWidth: .infinity).frame(height: 40)
                        .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(PressStyle(radius: 8, pressed: Color.black.opacity(0.1)))
                .disabled(session.busy)
                if session.canRetryRestore {
                    Button { session.restore() } label: {
                        Text("Try again").font(.web(14, 500)).foregroundStyle(p.text.color)
                            .frame(maxWidth: .infinity).frame(height: 32)
                            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 8)
                }
                if registerMode {
                    HStack(spacing: 0) {
                        Text("By creating an account you agree to the ")
                        Button { open("/terms") } label: { Text("Terms").foregroundStyle(p.accent.color) }.buttonStyle(.plain)
                        Text(" and ")
                        Button { open("/privacy") } label: { Text("Privacy Policy").foregroundStyle(p.accent.color) }.buttonStyle(.plain)
                        Text(".")
                    }
                    .font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    .frame(maxWidth: .infinity).multilineTextAlignment(.center)
                    .padding(.top, 12)
                }
                HStack(spacing: 4) {
                    Text(registerMode ? "Already have an account?" : "New here?").foregroundStyle(p.textMuted.color)
                    Button {
                        registerMode.toggle()
                        session.error = nil
                    } label: { Text(registerMode ? "Sign in" : "Create an account").font(.web(12.5, 500)).foregroundStyle(p.accent.color) }
                        .buttonStyle(.plain)
                }
                .font(.web(12.5))
                .frame(maxWidth: .infinity)
                .padding(.top, 20)
                }
                HStack(spacing: 0) {
                    Button { open("/privacy") } label: { Text("Privacy") }.buttonStyle(.plain)
                    Text(" · ")
                    Button { open("/terms") } label: { Text("Terms") }.buttonStyle(.plain)
                    Text(" · ")
                    Button { open("/support") } label: { Text("Support") }.buttonStyle(.plain)
                }
                .font(.web(12.5))
                .foregroundStyle(p.textMuted.color)
                .frame(maxWidth: .infinity)
                .padding(.top, 14)
            }
        }
        .padding(32)
        .frame(maxWidth: 400)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowMd(p)
        .task { session.loadSignInOptions() }
    }

    /// "Sign in with <core>": shown only when the server advertises the Universal Core (SessionModel.coreSignInName).
    private func coreButton(_ name: String, _ p: Palette) -> some View {
        Button {
            Task {
                guard !session.busy, let url = await session.beginCoreSignIn() else { return }
                do {
                    let callback = try await webAuth.authenticate(using: url, callbackURLScheme: SessionModel.coreCallbackScheme, preferredBrowserSession: .shared)
                    session.finishCoreSignIn(callback: callback)
                } catch {
                    // Cancelled by the person (or the sheet couldn't open): stay on the sign-in screen.
                }
            }
        } label: {
            Text(L10n.signInWithCore(name: name)).font(.web(15, 500)).foregroundStyle(.white)
                .frame(maxWidth: .infinity).frame(height: 40)
                .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 8, pressed: Color.black.opacity(0.1)))
        .disabled(session.busy)
        .accessibilityIdentifier("core-sign-in")
    }

    private func field<F: View>(_ label: String, _ p: Palette, @ViewBuilder _ input: () -> F) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.web(13, 500)).foregroundStyle(p.text.color)
            input()
                .font(.web(14))
                .foregroundStyle(p.text.color)
                .tint(p.text.color)
                .padding(.horizontal, 10)
                .frame(height: 40)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
    }

    private func footer(_ p: Palette) -> some View {
        VStack(spacing: 6) {
            if session.isStaging {
                Text("Server: \(session.host)").font(.web(12, 600)).foregroundStyle(Color.orange)
            }
            #if APP_STORE
            // App Store builds (apple-release.yml compiles with APP_STORE): no "preview" wording and no hidden server switch.
            Text(Self.versionLine)
                .font(.web(11.5))
                .foregroundStyle(p.textMuted.color)
            #else
            Text("Native preview · \(Self.versionLine) · \(CoreBridge.statusLine)")
                .font(.web(11.5))
                .foregroundStyle(p.textMuted.color)
                .onLongPressGesture(minimumDuration: 1.5) { session.toggleStaging() }
            #endif
        }
    }

    private func open(_ path: String) {
        let base = session.serverURL
        if let url = URL(string: base + path) { openURL(url) }
    }

    private func signIn() {
        guard !session.busy else { return }
        if registerMode {
            session.register(name: name, email: email, password: password)
        } else {
            session.signIn(email: email, password: password)
        }
    }

    private static var versionLine: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }
}
