import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// The one-time "Welcome to the new Notivelo" sheet (2.0): three bullets, What's new (the user guide) and Get started, in the
// shell's dialog style (`DialogCard`, shown by `DialogLayer` as `ShellSheet.welcome`). When it shows: `WelcomeGate`.
// Corpus mode never shows it, except for the look state "welcome" (CI screenshots, UITests/WelcomeSheetTests.swift).

extension Shell {
    /// On the shell's first appearance: the welcome sheet, once per install. Never over the look states' own dialogs.
    func offerWelcome(_ session: SessionModel) {
        let look = session.preview && LookData.state == "welcome"
        guard look || (!session.preview && WelcomeGate.shouldShow()) else { return }
        WelcomeGate.markShown()
        DispatchQueue.main.asyncAfter(deadline: .now() + (look ? 1.2 : 0.6)) { [weak self] in
            guard let self, self.sheet == nil, self.dialog == nil else { return }
            self.sheet = .welcome
        }
    }
}

struct WelcomeCard: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        DialogCard(title: L10n.welcomeTitle, width: width, close: close) {
            VStack(alignment: .leading, spacing: 12) {
                bullet(Self.deviceIcon, L10n.welcomeNative, p)
                bullet("cloud-off", L10n.welcomeOffline, p)
                bullet("user", L10n.welcomeAccount, p)
            }
        } foot: {
            DialogButton(title: L10n.welcomeWhatsNew) { openWhatsNew() }
                .accessibilityIdentifier("welcome-whats-new")
            DialogButton(title: L10n.welcomeStart, style: .primary) { close() }
                .accessibilityIdentifier("welcome-start")
        }
        // Every way out counts as dismissed: Get started, the close button, a tap outside (DialogLayer sets the sheet to nil).
        .onDisappear { WelcomeGate.dismiss() }
    }

    #if os(macOS)
    private static let deviceIcon = "monitor"
    #else
    private static let deviceIcon = "smartphone"
    #endif

    private func bullet(_ icon: String, _ text: String, _ p: Palette) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Icon(icon, 16, p.accent.color)
                .frame(width: 28, height: 28)
                .background(p.accentSoft.color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            Text(text).font(.web(14)).foregroundStyle(p.text.color).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
            Spacer(minLength: 0)
        }
    }

    private func close() { shell.sheet = nil }

    private func openWhatsNew() {
        #if canImport(UIKit)
        UIApplication.shared.open(WelcomeGate.whatsNewURL)
        #else
        NSWorkspace.shared.open(WelcomeGate.whatsNewURL)
        #endif
        close()
    }
}
