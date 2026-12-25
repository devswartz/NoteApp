import SwiftUI

/// Entry point for both the iPad/iPhone and the Mac app.
@main
struct NotiveloApp: App {
    @State private var session: SessionModel
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    #endif
    #if os(macOS)
    @NSApplicationDelegateAdaptor(MacAppDelegate.self) private var appDelegate
    #endif

    private static var shotLinkOpened = false

    init() {
        ShotArgs.apply() // -NVSampleData: before anything reads `previewSignedIn`
        #if os(macOS)
        MacAppDelegate.ignoreSavedWindowsInPreview() // tests and screenshots always get their window
        #endif
        Bdd.prepare() // BDD mode (Debug only): a new -bddSession starts from nothing
        _session = State(initialValue: SessionModel())
        ErrorReports.shared.start()
    }

    /// A link into the app. An invite link is kept whole (its `#e=` proof too) until its workspace is open (`KeptInvite`).
    private func open(_ url: URL) {
        if let invite = KeptInvite.from(url) {
            session.receiveInvite(invite)
        } else if let link = DeepLink.parse(url) {
            session.pendingLink = link
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                #if DEBUG
                .overlay(alignment: .bottom) {
                    if UserDefaults.standard.bool(forKey: "legacyImportProbe") { LegacySignInProbeLabel() }
                }
                #endif
                .onAppear {
                    Push.openLink = { link in session.pendingLink = link }
                    // -NVOpenURL <notivelo://…> (screenshots): the same path as a link opened from outside.
                    if let url = ShotArgs.openURL, !Self.shotLinkOpened { Self.shotLinkOpened = true; open(url) }
                }
                // A universal link (https://app.notiveloapp.com/w/…/p/…, /invite/<token>#e=…) opened from Messages, Mail, Safari.
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    guard let url = activity.webpageURL else { return }
                    open(url)
                }
                // notivelo://invite/<token>, notivelo://page/<id>, notivelo://w/<workspace>/p/<page>, the same paths on the web address.
                .onOpenURL { url in open(url) }
        }
        #if os(macOS)
        // A link opens in the window that is there, not in a new one.
        .handlesExternalEvents(matching: ["*"])
        // The CI runner's screen is 1024x768: in corpus preview the window fits it (WindowChrome puts it at the top left).
        .defaultSize(width: UserDefaults.standard.bool(forKey: "previewSignedIn") ? 1024 : 1280,
                     height: UserDefaults.standard.bool(forKey: "previewSignedIn") ? 740 : 800)
        .windowStyle(.hiddenTitleBar)
        .commands { MacCommands() }
        #endif
    }
}
