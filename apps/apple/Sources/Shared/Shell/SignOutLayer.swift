import SwiftUI

/// Over the shell and the check-email screen while signing out with unsent changes (`SessionModel.signOutStep`): "Syncing your
/// changes…" while they are sent, then "You have N unsynced changes" with Cancel and Sign out when some could not be.
struct SignOutLayer: View {
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        if let step = session.signOutStep {
            GeometryReader { geo in
                let width = geo.size.width, height = geo.size.height
                switch step {
                case .syncing:
                    toast.frame(width: width, height: height, alignment: .bottom).allowsHitTesting(false)
                case let .unsynced(count, locked):
                    ZStack(alignment: .top) {
                        theme.chrome.bgOverlay.color.contentShape(Rectangle()).onTapGesture { session.cancelSignOut() }
                        card(count, locked: locked, width: min(400, width - 32)).padding(.top, height * 0.12)
                    }
                    .frame(width: width, height: height)
                    .coversCanvas()
                }
            }
        }
    }

    private var toast: some View {
        let p = theme.chrome
        return Text(L10n.signOutSyncing).font(.web(13.5)).foregroundStyle(p.textInverse.color)
            .padding(.vertical, 10).padding(.horizontal, 16)
            .background(p.bgInverse.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .shadowLg(p)
            .padding(.bottom, 20)
    }

    private func card(_ count: Int, locked: Bool, width: CGFloat) -> some View {
        DialogCard(title: count == 1 ? L10n.signOutUnsyncedTitleOne : L10n.signOutUnsyncedTitle(n: count),
                   description: L10n.signOutUnsyncedMessage + (locked ? " " + L10n.signOutUnsyncedLocked : ""), width: width, close: { session.cancelSignOut() }, hasBody: false) {
            EmptyView()
        } foot: {
            DialogButton(title: L10n.commonCancel) { session.cancelSignOut() }
                .keyboardShortcut(.cancelAction)
            DialogButton(title: L10n.signOutUnsyncedConfirm, style: .danger) { session.confirmSignOut() }
                .keyboardShortcut(.defaultAction)
        }
    }
}
