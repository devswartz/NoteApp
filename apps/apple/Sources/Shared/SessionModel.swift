import Foundation
import Network
import NotiveloCore
import Observation

/// The signed-in session: one `Core` for the chosen server, the refresh token in the keychain,
/// and what the sidebar shows (workspaces, tree, tasks).
///
/// Core calls block until the server answers, so they run one at a time on `queue`; results come
/// back on the main thread. After every call the (rotating) refresh token is stored again.
/// `-previewSignedIn YES` on the command line skips sign-in with no network (CI screenshots).
@Observable
final class SessionModel {
    static let production = "https://app.notiveloapp.com"
    static let staging = "https://staging.notiveloapp.com"

    enum Phase { case restoring, signedOut, signedIn }

    /// Corpus mode: signed in as nobody, sample pages only.
    let preview: Bool
    private(set) var serverURL: String
    private(set) var phase: Phase = .signedOut
    private(set) var user: User?
    /// Shown on the sign-in screen.
    var error: String?
    private(set) var busy = false
    /// A kept sign-in that could not be resumed (e.g. offline): the sign-in screen offers to try again.
    private(set) var canRetryRestore = false

    private(set) var workspaces: [Workspace] = []
    /// The workspace of what is open (the notebook, page or Settings workspace in hand). Not a switcher: every workspace's
    /// notebooks and tasks show together (unified workspaces); this only says where per-workspace things (members, tags,
    /// teams, templates, trash, activity) come from right now. It follows the open notebook (`focusWorkspace`).
    private(set) var workspaceId: String?
    /// Each workspace's tree with its notebook roles, in workspace order (the notebook list's groups).
    private(set) var workspaceTrees: [UWWorkspaceTree] = []
    /// Every workspace's notebooks, sections and pages in one tree (built from `workspaceTrees`).
    private(set) var tree: Tree?
    /// Notebook id → its workspace id.
    @ObservationIgnored private(set) var notebookWorkspace: [String: String] = [:]
    /// Where new standalone tasks land when no single workspace chip is on (Settings > Workspaces, "Default").
    private(set) var defaultWorkspaceId: String?
    private(set) var tasks: [CoreTask] = [] {
        // Rights are per task (its own workspace and notebook): read again once the list changes (`TasksAcross.swift`).
        // Names are read again when someone is assigned or a task changes page (`TaskPeople.swift`).
        didSet {
            if oldValue.map({ $0.id }) != tasks.map({ $0.id }) { schedulePermissions() }
            if oldValue.map(Self.peopleStamp) != tasks.map(Self.peopleStamp) { loadTaskPeople() }
        }
    }
    private static func peopleStamp(_ t: CoreTask) -> String { "\(t.id) \(t.assigneeId ?? "") \(t.pageId ?? "")" }
    /// Names the core gave for people the member lists don't have (`TaskPeople.swift`).
    var namedPeople: [PeopleKey: [ShownPerson]] = [:]
    /// Each task's rights (`Core.taskPermissions`): task id → its role and what it allows.
    var taskPerms: [String: TaskPermission] = [:]
    @ObservationIgnored var permsWork: DispatchWorkItem?
    /// Goes up when the saved task views changed on the server (`SavedViewsHub`): the views are read again.
    var viewsVersion = 0
    /// Ticks not yet confirmed by the server (task id → done).
    private(set) var pendingDone: [String: Bool] = [:]
    /// Tasks ticked a moment ago (`TaskLinger`): the open lists keep their rows, dimmed.
    private(set) var lingering: Set<String> = []
    @ObservationIgnored private var lingerTurn: [String: Int] = [:]
    private(set) var loadError: String?
    private(set) var loading = false
    /// The device has a network path (the offline banner waits 30 s after this turns false).
    private(set) var online = true
    /// The app opened from the device's stored copy because the server could not be reached at start: nothing is sent until
    /// the sign-in could be resumed (tried again when the network comes back, and every 30 seconds).
    private(set) var offlineRestore = false
    @ObservationIgnored private var pathSatisfied = true
    /// The core's own offline flag (`Core.isOffline`, heard through its `SyncListener`): the last sync or queued write could not
    /// reach the server although the device may have a network path.
    var coreOffline = false
    /// Changes made on this device the server doesn't have yet (`Core.pendingChanges().total`): tree and task changes and pages
    /// with queued edits. The offline pill counts them.
    var pendingCount = 0
    /// Signing out with changes the server doesn't have: sending them, then the question (`SignOutLayer`).
    var signOutStep: SignOutStep?
    @ObservationIgnored private var preparingSignOut = false
    /// One sync at a time (`syncNow`); a request while one runs runs once more after it.
    @ObservationIgnored var syncing = false
    @ObservationIgnored var syncAgain = false
    /// Pages whose queued offline edits are being sent in the background (`Core.flushPageEdits`).
    @ObservationIgnored var flushing: Set<String> = []
    /// Where `flushPageEdits` runs: it blocks up to 15 s per page, so not on the core call queue.
    @ObservationIgnored let flushQueue = DispatchQueue(label: "com.devswartz.notivelo.flush", qos: .utility)
    @ObservationIgnored private var retryingRestore = false
    /// The workspace's members, tags and teams (what a task's assignee, tag and team ids point at).
    private(set) var membersBy: [String: [WorkspaceMember]] = [:]
    private(set) var tagsBy: [String: [TaskTag]] = [:]
    private(set) var teamsBy: [String: [TaskTeam]] = [:]
    /// Tasks with every field (task id → task): they come with every task list. Who made or finished a task and its team are
    /// only here, and "mine" and "done today" need them.
    private(set) var details: [String: TaskDetail] = [:]
    /// Your reminders on the tasks whose sheet was opened (task id → list).
    private(set) var reminders: [String: [TaskReminder]] = [:]
    /// What the search palette last found, and for which words.
    private(set) var searchResults: SearchResults?
    private(set) var searchedQuery = ""
    /// The workspace of each page the search found (page id → workspace name), for the hit's crumb.
    private(set) var searchPageWorkspace: [String: String] = [:]
    @ObservationIgnored private(set) var searchedKey = ""
    /// Pages shared with this person one by one ("Shared with me").
    var sharedPages: [SharedPageEntry] = []
    /// An invite link opened in the app (`KeptInvite`), kept on this device until its workspace is open: sign-up fills in
    /// the invited address and sends the link's proof, "Check your email" confirms with it, the shell opens the workspace.
    var pendingInvite: KeptInvite? = KeptInvite.saved {
        didSet { if pendingInvite != oldValue { KeptInvite.save(pendingInvite) } }
    }
    /// The shell is looking the kept invite up (`followInvite`).
    @ObservationIgnored private var followingInvite = false
    /// A link to a page, task or list opened in the app: the shell goes there once signed in and the workspace is loaded.
    var pendingLink: DeepLink?
    /// What the server says about the locked pages (password set, unlocked, tries).
    var lockStatus: LockedNotesStatus?
    /// This sign-in has unlocked the locked pages (they stay open until 5 minutes without activity).
    var locksOpen = false

    @ObservationIgnored fileprivate var searchWork: DispatchWorkItem?
    @ObservationIgnored fileprivate var core: Core
    @ObservationIgnored fileprivate var taskRefreshWork: DispatchWorkItem?
    @ObservationIgnored private var savedToken: String?
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    @ObservationIgnored private let queue = DispatchQueue(label: "com.devswartz.notivelo.core", qos: .userInitiated)
    /// Opening pages: never behind the serial queue's syncs and server reads (the core is safe from several threads, and opening a
    /// page live answers at once from the store).
    @ObservationIgnored private let pageQueue = DispatchQueue(label: "com.devswartz.notivelo.pages", qos: .userInitiated, attributes: .concurrent)
    /// Resuming the kept sign-in in the background, also off the serial queue.
    @ObservationIgnored private let authQueue = DispatchQueue(label: "com.devswartz.notivelo.auth", qos: .userInitiated)
    /// Writes every new refresh token to the keychain the moment the core rotates it (`TokenListener`).
    @ObservationIgnored private var tokenKeeper: TokenKeeper?
    /// When the last page prefetch ran, per workspace.
    @ObservationIgnored private var prefetchedAt: [String: Date] = [:]
    @ObservationIgnored private var prefetching = false
    /// The rescue of the old app's unsynced page edits ran this launch (`rescueLegacyEdits`).
    @ObservationIgnored var rescueTried = false

    init() {
        let defaults = UserDefaults.standard
        preview = defaults.bool(forKey: "previewSignedIn")
        // -NVServer (Debug store screenshots, ShotArgs): a loopback demo server; nil in Release.
        let url = ShotArgs.server ?? (defaults.bool(forKey: "useStaging") ? Self.staging : Self.production)
        serverURL = url
        core = Bdd.on ? Bdd.makeCore() : preview ? Core(serverUrl: url) : Self.makeCore(url)
        if !preview {
            keepTokens()
            watchNetwork()
        }
        if preview {
            user = Bdd.on ? BddStore.shared.user : User(id: "preview", email: "preview@notivelo", name: "Preview", color: "#3b82f6", emailVerified: true)
            phase = .signedIn
            // -lookState sign-in-core / sign-up-core (CI pictures): the first screen when accounts are made at the Notivelo
            // account, with example values and no network.
            if Self.signInLook {
                user = nil
                phase = .signedOut
                coreSignInName = "Notivelo account"
                passwordsAllowed = false
                coreSignup = .explain
            }
        } else {
            restore()
            if pendingInvite?.email == nil { lookUpInvite() }
            // -NVEmail / -NVPassword (Debug store screenshots against a loopback server only): sign in once.
            if let c = ShotArgs.credentials, phase != .signedIn { signIn(email: c.email, password: c.password) }
        }
    }

    var isStaging: Bool { serverURL != Self.production }
    var host: String { URL(string: serverURL)?.host ?? serverURL }
    var workspace: Workspace? { workspaces.first { $0.id == workspaceId } }

    func isDone(_ task: CoreTask) -> Bool { pendingDone[task.id] ?? task.done }

    /// Follows the device's connection; back online, the tree and tasks are read again.
    private func watchNetwork() {
        let monitor = NWPathMonitor()
        pathMonitor = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            DispatchQueue.main.async {
                guard let self else { return }
                let now = path.status == .satisfied
                self.pathSatisfied = now
                // No path: the core tries each request once, briefly (and opening a page never waits on the server).
                self.core.setNetworkReachable(reachable: now)
                let wasOffline = !self.online
                self.online = now
                if now && self.phase == .signedIn {
                    if self.offlineRestore { self.retryOfflineRestore() } else if wasOffline { self.reload() }
                }
            }
        }
        monitor.start(queue: DispatchQueue(label: "com.devswartz.notivelo.path"))
    }

    // MARK: Sign-in

    /// Resume the sign-in kept in the keychain for this server, if any.
    ///
    /// Offline first: when this device has the account's stored copy (the user last seen and their workspaces), the app opens
    /// from it at once and the sign-in is checked in the background (`retryOfflineRestore`). The sign-in form only comes back when
    /// the server really rejects the token (`ResumeOutcome.signedOut`): never for no network, a timeout or another error.
    func restore() {
        guard let token = Keychain.read(account: serverURL) else {
            if importLegacySignIn() { return }
            phase = .signedOut
            canRetryRestore = false
            return
        }
        error = nil
        if let stored = Self.storedUser(serverURL), core.cachedWorkspaces()?.isEmpty == false {
            openOffline(stored, token: token)
            return
        }
        // Nothing stored to show: wait for the server ("Signing in…").
        phase = .restoring
        let core = self.core
        authQueue.async {
            let outcome = core.resumeSession(refreshToken: token)
            DispatchQueue.main.async {
                guard core === self.core else { return }
                switch outcome {
                case let .restored(s):
                    self.didSignIn(s.user, token: core.refreshToken() ?? s.refreshToken)
                case .signedOut:
                    self.phase = .signedOut
                    self.forgetToken()
                    self.canRetryRestore = false
                    self.error = "You were signed out. Sign in again."
                case .offline(let message), .failed(_, let message):
                    // The token is kept: "Try again" (and the next launch) resumes it.
                    self.phase = .signedOut
                    self.canRetryRestore = true
                    self.error = "Can’t reach the server. Check your connection and try again." + (message.isEmpty ? "" : " (\(message))")
                }
            }
        }
    }

    /// No native token: take over the old app's sign-in if its token is still in the keychain (`LegacySignIn`: Capacitor on iOS,
    /// Tauri on the Mac). True while it runs ("Signing in…"). Rejected or unreachable: the normal sign-in shows, with no message
    /// (unreachable keeps the old item, so the next launch tries again).
    private func importLegacySignIn() -> Bool {
        guard let old = LegacySignIn.findInKeychain(server: serverURL) else { return false }
        phase = .restoring
        error = nil
        let core = self.core
        let account = serverURL
        authQueue.async {
            var signedIn: SignedIn?
            let result = LegacySignIn.run(
                hasNativeToken: false,
                find: { old },
                fork: { token in
                    do {
                        signedIn = try core.importSession(oldRefreshToken: token)
                        return .imported
                    } catch CoreError.SignedOut {
                        return .rejected
                    } catch {
                        // No network, 429, 5xx, a proxy's page: keep the old item for the next launch.
                        return .unreachable
                    }
                },
                // The core's `TokenListener` wrote the new token synchronously before `importSession` returned.
                newTokenStored: { Keychain.read(account: account) != nil },
                delete: LegacySignIn.deleteFromKeychain)
            DispatchQueue.main.async {
                guard core === self.core else { return }
                if result == .imported, let s = signedIn {
                    self.didSignIn(s.user, token: core.refreshToken() ?? s.refreshToken)
                } else {
                    self.phase = .signedOut
                    self.canRetryRestore = false
                }
            }
        }
        return true
    }

    /// Open the app from the store at once, with the kept sign-in handed to the core unchecked (`Core.resumeOffline`), and resume
    /// it in the background. Until that works, calls that need the server wait (`offlineRestore`); local-first ones run.
    private func openOffline(_ stored: User, token: String) {
        offlineRestore = true
        online = pathSatisfied
        savedToken = token
        core.resumeOffline(refreshToken: token, user: stored)
        user = stored
        error = nil
        canRetryRestore = false
        phase = .signedIn
        listenToSync()
        loadWorkspaces()
        retryOfflineRestore()
    }

    private func scheduleOfflineRetry() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self, self.offlineRestore else { return }
            self.retryOfflineRestore()
        }
    }

    /// Resume the sign-in (at launch, when the network comes back, every 30 s): on success the lists are read from the server; if
    /// the server rejects the token the sign-in screen comes back; otherwise it stays offline (the pill) and tries again later.
    func retryOfflineRestore() {
        guard offlineRestore, !retryingRestore, let kept = savedToken ?? Keychain.read(account: serverURL) else { return }
        retryingRestore = true
        let core = self.core
        authQueue.async {
            // A live page or a queued change may already have refreshed the session: the core resumes with the newest token.
            let outcome = core.resumeSession(refreshToken: kept)
            DispatchQueue.main.async {
                guard core === self.core else { return }
                self.retryingRestore = false
                guard self.offlineRestore else { return }
                switch outcome {
                case let .restored(s):
                    self.offlineRestore = false
                    self.coreOffline = false
                    self.online = self.pathSatisfied
                    self.didSignIn(s.user, token: core.refreshToken() ?? s.refreshToken)
                    self.reload()
                case .signedOut:
                    self.forgetToken()
                    self.offlineRestore = false
                    self.endSession(message: "You were signed out. Sign in again.")
                case .offline, .failed:
                    self.coreOffline = true
                    self.scheduleOfflineRetry()
                }
            }
        }
    }

    /// The signed-in person as last seen on this device (kept so the app can open offline).
    private static func storedUser(_ server: String) -> User? {
        guard let d = UserDefaults.standard.dictionary(forKey: "lastUser \(server)"),
              let id = d["id"] as? String, let email = d["email"] as? String, let name = d["name"] as? String,
              let color = d["color"] as? String else { return nil }
        return User(id: id, email: email, name: name, color: color, emailVerified: d["verified"] as? Bool ?? true)
    }

    private func rememberUser(_ u: User) {
        guard !preview, u.emailVerified else { return }
        UserDefaults.standard.set(["id": u.id, "email": u.email, "name": u.name, "color": u.color, "verified": u.emailVerified], forKey: "lastUser \(serverURL)")
    }

    func signIn(email: String, password: String) {
        let email = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !email.isEmpty, !password.isEmpty else {
            error = "Enter your email and password."
            return
        }
        busy = true
        error = nil
        let core = self.core
        queue.async {
            let result = Result { try core.signIn(email: email, password: password) }
            let latest = core.refreshToken()
            DispatchQueue.main.async {
                guard core === self.core else { return }
                self.busy = false
                switch result {
                case let .success(s): self.didSignIn(s.user, token: latest ?? s.refreshToken)
                case let .failure(e): self.error = CoreBridge.message(e, signingIn: true)
                }
            }
        }
    }

    // MARK: Sign in with the Universal Core (docs/design/core-auth-migration.md §6)

    /// "Sign in with <name>": set only when the server advertises the core for the apps (`Core.signInOptions`).
    private(set) var coreSignInName: String?
    /// False once the server has switched to the core only (AUTH_MODE=oidc): the password form hides.
    private(set) var passwordsAllowed = true
    /// "Create account" on the first screen when accounts are made at the core (`passwordsAllowed` is false):
    /// straight to its sign-up page, through the view that explains the next page, or by invitation only.
    private(set) var coreSignup: CoreSignup = .off
    /// The last core sign-up came back refused by the core (`oidc_create_refused`).
    private(set) var coreCreateRefused = false
    /// The sign-in in the browser was started from "Create account" (also on its one retry).
    private var coreSignUpPending = false
    /// Just signed in through "Create account": the shell says once which account this is, with Sign out. A browser
    /// the core already knew continues as that account without showing the sign-up page.
    private(set) var signedUpNotice = false
    func takeSignedUpNotice() -> Bool {
        defer { signedUpNotice = false }
        return signedUpNotice
    }
    /// The app's registered redirect (the URL scheme in project.yml) for ASWebAuthenticationSession.
    static let coreCallbackScheme = "com.devswartz.notivelo"
    static let coreRedirectURI = "com.devswartz.notivelo:/oauth/callback"

    /// The look states of the first screen (`sign-in-core`, `sign-up-core`): corpus mode only.
    static var signInLook: Bool {
        UserDefaults.standard.bool(forKey: "previewSignedIn") && ["sign-in-core", "sign-up-core"].contains(LookData.state ?? "")
    }

    /// Ask the server what the sign-in screen should offer. Quietly keeps the password form when offline.
    func loadSignInOptions() {
        guard !Self.signInLook else { return }
        let core = self.core
        queue.async {
            let o = try? core.signInOptions()
            DispatchQueue.main.async {
                guard core === self.core else { return }
                self.coreSignInName = o?.coreName
                self.passwordsAllowed = o?.passwords ?? true
                self.coreSignup = o?.coreSignup ?? .off
            }
        }
    }

    /// Step 1: the URL to open in ASWebAuthenticationSession (nil, with `error` set, if it can't start).
    /// `signUp` ("Create account"): the core opens on its sign-up page when it supports that.
    func beginCoreSignIn(signUp: Bool = false) async -> URL? {
        coreCreateRefused = false
        coreSignUpPending = signUp
        busy = true
        error = nil
        let core = self.core
        let result: Result<CoreSignInStart, Error> = await withCheckedContinuation { cont in
            queue.async {
                cont.resume(returning: Result {
                    try signUp ? core.beginCoreSignUp(redirectUri: Self.coreRedirectURI) : core.beginCoreSignIn(redirectUri: Self.coreRedirectURI)
                })
            }
        }
        busy = false
        switch result {
        case let .success(start): return URL(string: start.authorizeUrl)
        case let .failure(e):
            error = CoreBridge.message(e)
            return nil
        }
    }

    /// Step 2: the callback URL the browser came back with. Signs in like `signIn` (the token goes to the keychain).
    /// `done` (signed in or not; `error` says why not) for a sign-in again while signed in (Members' "Sign in again").
    func finishCoreSignIn(callback: URL, then done: ((Bool) -> Void)? = nil) {
        busy = true
        error = nil
        let core = self.core
        queue.async {
            let result = Result { try core.finishCoreSignIn(callbackUrl: callback.absoluteString) }
            let latest = core.refreshToken()
            DispatchQueue.main.async {
                guard core === self.core else { return }
                self.busy = false
                switch result {
                case let .success(s):
                    if self.coreSignUpPending { self.signedUpNotice = true }
                    self.coreSignUpPending = false
                    self.didSignIn(s.user, token: latest ?? s.refreshToken)
                    done?(true)
                case let .failure(e):
                    defer { done?(false) }
                    if case let .Server(_, _, code)? = e as? CoreError, code == "access_denied" { return } // cancelled: say nothing
                    // The account's sign-up page didn't open (a core that refuses `prompt=create`): the sign-in
                    // screen starts once more, through the sign-in page (SignInScreen.startCore).
                    if case let .Server(_, _, code)? = e as? CoreError, code == "oidc_create_refused" { self.coreCreateRefused = true }
                    self.error = CoreBridge.message(e)
                }
            }
        }
    }

    /// Create an account (`Core.register`) and sign in to it. The server then wants the address confirmed first
    /// (`needsEmailCheck`: the "Check your email" screen).
    func register(name: String, email: String, password: String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let email = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !email.isEmpty, !password.isEmpty else {
            error = "Enter your name, email and a password."
            return
        }
        guard password.count >= 8, password.count <= 72 else {
            error = "Use a password of 8 to 72 characters."
            return
        }
        busy = true
        error = nil
        let core = self.core
        // From an invite link: its proof goes along, and for the invited address the account starts confirmed and joined.
        let invite = pendingInvite?.link
        queue.async {
            let result = Result { try core.registerInvited(name: name, email: email, password: password, invite: invite) }
            let latest = core.refreshToken()
            DispatchQueue.main.async {
                guard core === self.core else { return }
                self.busy = false
                switch result {
                case let .success(s): self.didSignIn(s.user, token: latest ?? s.refreshToken)
                case let .failure(e): self.error = SessionModel.plainMessage(e)
                }
            }
        }
    }

    /// Signed in, but the address isn't confirmed yet: the shell shows "Check your email" instead of the app.
    var needsEmailCheck: Bool { phase == .signedIn && !preview && user?.emailVerified == false }

    /// "I've verified, continue": ask the server again (the refresh token's session carries the user as it is now).
    func recheckEmail(then done: @escaping (String?) -> Void) {
        guard let token = savedToken ?? Keychain.read(account: serverURL) else { done("Sign in again."); return }
        let core = self.core
        queue.async {
            let result = Result { try core.restoreSession(refreshToken: token) }
            let latest = core.refreshToken()
            DispatchQueue.main.async {
                guard core === self.core else { return }
                switch result {
                case let .success(s):
                    self.didSignIn(s.user, token: latest ?? s.refreshToken)
                    done(s.user.emailVerified ? nil : "Not confirmed yet. Open the link in the email we sent, then try again.")
                case let .failure(e):
                    done(SessionModel.plainMessage(e))
                }
            }
        }
    }

    /// Delete the account (the password is asked again). The core signs out when the server has deleted it: this device then
    /// forgets the account too (sign-in token, remembered user, recent and favourite pages, the picture cache) and the app
    /// returns to its sign-in screen.
    func deleteAccount(password: String, then done: @escaping (Result<Void, Error>) -> Void) {
        let pushToken = Push.token
        call({
            if let pushToken { try? $0.unregisterPushDevice(token: pushToken) }
            try $0.deleteAccount(password: password)
        }) { result in
            if case .success = result {
                self.forgetToken()
                let defaults = UserDefaults.standard
                for key in ["recentPages", "favouritePages", TreeExpansion.sectionsKey, TreeExpansion.workspacesKey, self.workspaceKey, "lastUser \(self.serverURL)"] + NavMemory.allKeys { defaults.removeObject(forKey: key) }
                MediaCache.shared.clearAll()
                self.endSession(message: nil)
            }
            done(result)
        }
    }

    /// Send this device's push token to the server (iOS and Mac; after sign-in and when APNs gives a new token). The Mac sends
    /// "ios" too: the server takes only ios/android, and its APNs channel serves Mac tokens the same way (same bundle id/topic).
    func registerPush() {
        guard !preview, phase == .signedIn, let token = Push.token else { return }
        call({ try $0.registerPushDevice(token: token, platform: "ios") }) { _ in }
    }

    /// Sign out. Unsent changes are sent first, for a few seconds at most; when some are left the person is asked
    /// ("You have N unsynced changes"). With nothing unsent this signs out at once.
    func signOut() {
        guard !preview else { endSignIn(); return }
        guard !preparingSignOut, signOutStep == nil else { return }
        preparingSignOut = true
        let core = self.core
        DispatchQueue.main.asyncAfter(deadline: .now() + SignOutStep.noticeAfter) { [weak self] in
            guard let self, self.preparingSignOut, core === self.core else { return }
            self.signOutStep = .syncing
        }
        // Off the serial queue: a sync running there must not hold the question back.
        DispatchQueue.global(qos: .userInitiated).async {
            // The open page is still open here: it sends its own edits, and the core waits for it.
            let left = core.prepareSignOut(maxMs: SignOutStep.syncMs)
            DispatchQueue.main.async {
                guard core === self.core else { return }   // the session ended meanwhile
                self.preparingSignOut = false
                self.signOutStep = SignOutStep.after(unsent: Int(left.total), locked: !left.unkeptPages.isEmpty)
                if self.signOutStep == nil { self.endSignIn() }
            }
        }
    }

    func cancelSignOut() { signOutStep = nil }

    /// "Sign out" in the question.
    func confirmSignOut() {
        guard case .unsynced? = signOutStep else { return }
        endSignIn()
    }

    /// Signs out now. The core keeps what the server doesn't have for this account.
    private func endSignIn() {
        TaskHistory.shared.clear()
        if !preview {
            let core = self.core
            let pushToken = Push.token
            queue.async {
                if let pushToken { try? core.unregisterPushDevice(token: pushToken) }
                core.signOut()
            }
            forgetToken()
        }
        endSession(message: nil)
    }

    /// The profile as the server has it now (Settings > Profile): the signed-in copy follows.
    func profileChanged(_ updated: User) {
        guard phase == .signedIn else { return }
        user = updated
        rememberUser(updated)
    }

    /// Change the sign-in password. The server signs out every other device and gives this one a fresh session: its refresh
    /// token is kept like a sign-in's, and the locked pages lock again.
    func changePassword(current: String, new: String, then done: @escaping (Result<Void, Error>) -> Void) {
        call({ core -> (SignedIn, String?) in
            let signedIn = try core.changePassword(currentPassword: current, newPassword: new)
            return (signedIn, core.refreshToken())
        }) { result in
            switch result {
            case let .success((signedIn, latest)):
                self.store(latest ?? signedIn.refreshToken)
                self.user = signedIn.user
                self.locksOpen = false
                self.loadLockStatus()
                self.refreshTasks()
                done(.success(()))
            case let .failure(e):
                done(.failure(e))
            }
        }
    }

    /// The hidden staging switch (long-press the version line on the sign-in screen).
    func toggleStaging() {
        guard phase != .signedIn else { return }
        let staging = !isStaging
        UserDefaults.standard.set(staging, forKey: "useStaging")
        serverURL = staging ? Self.staging : Self.production
        replaceCore(Self.makeCore(serverURL))
        error = nil
        restore()
    }

    private func didSignIn(_ user: User, token: String) {
        store(token)
        self.user = user
        rememberUser(user)
        error = nil
        canRetryRestore = false
        phase = .signedIn
        listenToSync()
        loadWorkspaces()
    }

    private func endSession(message: String?) {
        core.clearSyncListener()
        core.setSavedViewsListener(listener: nil)
        core.stopServerEvents()
        taskPerms = [:]
        coreOffline = false
        pendingCount = 0
        signOutStep = nil
        preparingSignOut = false
        MediaCache.shared.clearAll()   // the next person on this device must not find this account's pictures (the web clears its cache too)
        syncing = false
        syncAgain = false
        replaceCore(preview ? Core(serverUrl: serverURL) : Self.makeCore(serverURL))
        savedToken = nil
        user = nil
        offlineRestore = false
        online = pathSatisfied
        UserDefaults.standard.removeObject(forKey: "lastUser \(serverURL)")
        workspaces = []
        workspaceId = nil
        workspaceTrees = []
        tree = nil
        notebookWorkspace = [:]
        defaultWorkspaceId = nil
        tasks = []
        pendingDone = [:]
        membersBy = [:]
        namedPeople = [:]
        tagsBy = [:]
        teamsBy = [:]
        searchPageWorkspace = [:]
        details = [:]
        reminders = [:]
        searchResults = nil
        sharedPages = []
        lockStatus = nil
        locksOpen = false
        loadError = nil
        loading = false
        busy = false
        canRetryRestore = false
        error = message
        phase = .signedOut
    }

    /// A core with the on-device store (nv-store): reads fall back to the stored copies offline,
    /// and `cached*` give the last copy at once. One file per server, in Application Support,
    /// excluded from backups. Without a usable folder, a core without a store.
    private static func makeCore(_ url: String) -> Core {
        let fm = FileManager.default
        guard var dir = try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Store", isDirectory: true) else { return Core(serverUrl: url) }
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        let file = dir.appendingPathComponent("notivelo-\(URL(string: url)?.host ?? "server").sqlite")
        return Core.withStore(serverUrl: url, dbPath: file.path)
    }

    /// Keep the newest refresh token in the keychain. The keeper writes the core's current token (or this one), in order with the
    /// rotations it hears, so an older token never overwrites a newer one.
    private func store(_ token: String?) {
        guard let token, token != savedToken else { return }
        tokenKeeper?.save(token)
        savedToken = token
    }

    /// The server rejected the sign-in (`CoreError.SignedOut` / `ResumeOutcome.signedOut`, a 401 on the refresh): delete the kept
    /// token. The only thing that does: no network, a timeout, or a 401/403 from some other call never do.
    private func forgetToken() {
        if let tokenKeeper { tokenKeeper.forget() } else { Keychain.delete(account: serverURL) }
        savedToken = nil
    }

    /// Hear the core's token rotations (a live page refreshes on its own thread) and keep each in the keychain at once.
    private func keepTokens() {
        let keeper = TokenKeeper(account: serverURL)
        tokenKeeper = keeper
        core.setTokenListener(listener: keeper)
    }

    /// A new core (sign-out, the staging switch): it keeps its tokens too and knows the device's network.
    private func replaceCore(_ new: Core) {
        if !preview {
            core.clearTokenListener()
            tokenKeeper?.stop()
        }
        core = new
        guard !preview else { return }
        keepTokens()
        core.setNetworkReachable(reachable: pathSatisfied)
    }

    // MARK: Core calls

    /// Run `work` on the core queue; `done` gets the result on the main thread. A call that
    /// finds the session gone ends it here too.
    ///
    /// `localFirst`: also while the app opened offline (`offlineRestore`), for the calls that work from the on-device store and
    /// queue what they change (sync, `queue*` tree writes, opening a page live). The core still holds the kept refresh token then
    /// (`Core.resumeOffline`), so they wait for the network instead of failing.
    ///
    /// `aside`: on a queue of its own instead of the serial one, for opening pages (never behind a sync or a slow server read).
    func call<T>(localFirst: Bool = false, aside: Bool = false, _ work: @escaping (Core) throws -> T,
                 then done: @escaping (Result<T, Error>) -> Void) {
        // BDD mode: pages open live on the session's own offline core (local first, aside); every other call stays refused.
        guard !preview || (Bdd.on && localFirst && aside), phase == .signedIn, localFirst || !offlineRestore else {
            done(.failure(CancellationError()))
            return
        }
        let core = self.core
        (aside ? pageQueue : queue).async {
            let result = Result { try work(core) }
            let latest = core.refreshToken()
            DispatchQueue.main.async {
                guard core === self.core, self.phase == .signedIn else {
                    done(.failure(CancellationError()))
                    return
                }
                self.store(latest)
                if case let .failure(e) = result, (e as? CoreError) == .SignedOut {
                    self.forgetToken()
                    self.endSession(message: CoreBridge.message(e))
                }
                done(result)
            }
        }
    }

    /// A quick local read of the core (the on-device store), on the calling thread. Nil in corpus mode.
    func local<T>(_ read: (Core) -> T) -> T? {
        guard !preview else { return nil }
        return read(core)
    }

    // MARK: Workspaces, the combined tree, tasks

    private var workspaceKey: String { "workspaceId \(serverURL)" }

    /// The workspace list: the stored copy first (instant, with the stored trees), then the server's, then every workspace synced.
    func loadWorkspaces() {
        loading = true
        if workspaces.isEmpty, let cached = core.cachedWorkspaces(), !cached.isEmpty {
            setWorkspaces(cached)
            showCachedLists()
        }
        call({ try $0.workspaces() }) { result in
            self.loading = false
            switch result {
            case let .success(list):
                self.setWorkspaces(list)
                self.loadError = list.isEmpty ? "No workspaces yet. Create one in Settings > Workspaces." : nil
                self.reload()
            case let .failure(e):
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
            }
        }
        // Icons, colours and the user's own order (WorkspaceLook.swift).
        loadWorkspaceLooks()
    }

    /// The workspaces in the user's order again (Move up / Move down, or the account's order arrived): the stored copy, which
    /// the core keeps in that order; no server read, so it works offline too.
    func showWorkspaceOrder() {
        guard !preview, let cached = core.cachedWorkspaces(), !cached.isEmpty else { return }
        setWorkspaces(cached)
        setTrees(workspaceTrees)
    }

    /// A new workspace list: the default and the open workspace kept when still there.
    private func setWorkspaces(_ list: [Workspace], defaultId: String? = nil) {
        workspaces = list
        let ids = Set(list.map(\.id))
        if let defaultId, ids.contains(defaultId) {
            UserDefaults.standard.set(defaultId, forKey: UnifiedAPI.defaultWorkspaceKey(serverURL))
        }
        let savedDefault = defaultId ?? UserDefaults.standard.string(forKey: UnifiedAPI.defaultWorkspaceKey(serverURL))
        defaultWorkspaceId = savedDefault.flatMap { ids.contains($0) ? $0 : nil } ?? list.first?.id
        if workspaceId == nil || !ids.contains(workspaceId ?? "") {
            let saved = UserDefaults.standard.string(forKey: workspaceKey)
            workspaceId = saved.flatMap { ids.contains($0) ? $0 : nil } ?? defaultWorkspaceId
        }
        let dropped = workspaceTrees.contains { !ids.contains($0.workspace.id) }
        if dropped { setTrees(workspaceTrees.filter { ids.contains($0.workspace.id) }) }
    }

    /// The stored trees and tasks of every workspace, shown at once (before the sync answers).
    private func showCachedLists() {
        guard !preview, tree == nil else { return }
        if let a = core.uwCachedAccount(), !a.trees.isEmpty {
            showAccount(a)
        } else {
            let trees = core.uwCachedTrees(workspaces)
            if !trees.isEmpty { setTrees(trees) }
        }
        if let list = core.uwCachedAccountTasks(workspaces.map(\.id)) { showTasks(list) }
    }

    /// The combined tree (stored or synced): its workspace list, default workspace and trees.
    func showAccount(_ a: UWAccount) {
        if !a.workspaces.isEmpty { setWorkspaces(a.workspaces, defaultId: a.defaultWorkspaceId) }
        setTrees(a.trees)
    }

    /// Show these workspaces' trees: one combined tree, notebooks in workspace order.
    func setTrees(_ list: [UWWorkspaceTree]) {
        let order = Dictionary(uniqueKeysWithValues: workspaces.enumerated().map { ($1.id, $0) })
        let sorted = list.sorted { (order[$0.workspace.id] ?? Int.max) < (order[$1.workspace.id] ?? Int.max) }
        workspaceTrees = sorted
        var map: [String: String] = [:]
        for t in sorted { for nb in t.tree.notebooks { map[nb.id] = t.workspace.id } }
        notebookWorkspace = map
        tree = Tree(notebooks: sorted.flatMap { $0.tree.notebooks.sorted { $0.position < $1.position } },
                    sections: sorted.flatMap(\.tree.sections), pages: sorted.flatMap(\.tree.pages))
    }

    /// One workspace's tree changed (a tree write, a sync of it): the combined tree follows.
    func replaceTree(_ ws: String, _ new: Tree) {
        guard let w = workspaces.first(where: { $0.id == ws }) else { return }
        var roles: [String: UWRole] = [:]
        var only: Set<String> = []
        let old = workspaceTrees.first { $0.workspace.id == ws }
        for nb in new.notebooks {
            roles[nb.id] = old?.roles[nb.id] ?? UnifiedAPI.derivedRole(nb, workspaceRole: w.role)
            if old?.onlyMe.contains(nb.id) ?? (nb.visibility == "private") { only.insert(nb.id) }
        }
        let entry = UWWorkspaceTree(workspace: w, tree: new, roles: roles, onlyMe: only)
        setTrees(workspaceTrees.filter { $0.workspace.id != ws } + [entry])
    }

    // MARK: Which workspace a thing belongs to

    func workspaceOf(notebook id: String?) -> String? {
        guard let id else { return nil }
        return notebookWorkspace[id]
    }

    func workspaceOf(section id: String?) -> String? {
        guard let id, let s = tree?.sections.first(where: { $0.id == id }) else { return nil }
        return notebookWorkspace[s.notebookId]
    }

    func workspaceOf(page id: String?) -> String? {
        guard let id, let p = tree?.pages.first(where: { $0.id == id }) else { return nil }
        return workspaceOf(section: p.sectionId)
    }

    func workspaceOf(task id: String) -> String? {
        if let t = tasks.first(where: { $0.id == id }), !t.workspaceId.isEmpty { return t.workspaceId }
        if let d = details[id], !d.workspaceId.isEmpty { return d.workspaceId }
        return nil
    }

    func workspaceNamed(_ id: String?) -> Workspace? {
        guard let id else { return nil }
        return workspaces.first { $0.id == id }
    }

    /// Your role on a notebook (View, Edit, Manage). Corpus mode: Manage.
    func role(notebook id: String?) -> UWRole {
        if preview { return .manage }
        guard let id, let ws = notebookWorkspace[id], let t = workspaceTrees.first(where: { $0.workspace.id == ws }) else { return .edit }
        return t.roles[id] ?? .edit
    }

    /// Whether only you can open the notebook (the lock icon).
    func onlyMe(notebook id: String) -> Bool {
        if preview { return shownTree?.notebooks.first { $0.id == id }?.visibility == "private" }
        guard let ws = notebookWorkspace[id] else { return false }
        return workspaceTrees.first { $0.workspace.id == ws }?.onlyMe.contains(id) ?? false
    }

    /// The notebook in hand (its role decides whether the tree can be edited).
    private(set) var openNotebookId: String?

    /// The notebook in hand changed: remember it, and make its workspace the open one.
    func focusNotebook(_ id: String?) {
        openNotebookId = id
        if let ws = workspaceOf(notebook: id) { focusWorkspace(ws) }
    }

    /// Make this the workspace of what is open (no reload: every workspace is already shown). Its members, tags and teams
    /// load when not loaded yet.
    func focusWorkspace(_ id: String) {
        guard id != workspaceId, workspaces.contains(where: { $0.id == id }) || preview else { return }
        workspaceId = id
        if !preview { UserDefaults.standard.set(id, forKey: workspaceKey) }
        if membersBy[id] == nil { loadLookups(only: id) }
    }

    /// A workspace's members, tags and teams, loaded when not loaded yet, without making it the open workspace (a task's
    /// pickers; Mac audit 75).
    func ensureLookups(_ id: String) {
        guard !preview, membersBy[id] == nil, workspaces.contains(where: { $0.id == id }) else { return }
        loadLookups(only: id)
    }

    /// Older name of `focusWorkspace` (links and invites open things in a workspace).
    func selectWorkspace(_ id: String) { focusWorkspace(id) }

    /// The default workspace (Settings > Workspaces): shown at once, then saved on the server (`set_default_workspace`).
    func setDefaultWorkspace(_ id: String) {
        let before = defaultWorkspaceId
        defaultWorkspaceId = id
        guard !preview else { return }
        UserDefaults.standard.set(id, forKey: UnifiedAPI.defaultWorkspaceKey(serverURL))
        call({ try $0.uwSetDefaultWorkspace(id) }) { result in
            if case let .failure(e) = result, !(e is CancellationError) {
                self.defaultWorkspaceId = before
                if let before { UserDefaults.standard.set(before, forKey: UnifiedAPI.defaultWorkspaceKey(self.serverURL)) }
                ShellBridge.shared.shell?.say(SessionModel.plainMessage(e))
            }
        }
    }

    // MARK: Invite links

    /// An invite link came in (NotiveloApp): kept, then looked up for its workspace and the invited address. The same link
    /// again keeps what is known (and its proof, when the new copy has none).
    func receiveInvite(_ invite: KeptInvite) {
        var invite = invite
        if let old = pendingInvite, old.token == invite.token {
            invite.proof = invite.proof ?? old.proof
            invite.workspaceId = old.workspaceId
            invite.email = old.email
            invite.pageId = old.pageId
        }
        pendingInvite = invite
        if invite.email == nil { lookUpInvite() }
    }

    /// The kept invite's workspace, invited address and page (GET /invites/:token, public: also signed out).
    private func lookUpInvite() {
        guard !preview, let token = pendingInvite?.token else { return }
        let core = self.core
        queue.async {
            let result = Result { try core.inviteInfo(token: token) }
            DispatchQueue.main.async {
                guard core === self.core, var invite = self.pendingInvite, invite.token == token, case let .success(info) = result else { return }
                invite.workspaceId = info.workspaceId
                invite.email = info.email
                invite.pageId = info.page?.id
                self.pendingInvite = invite
            }
        }
    }

    /// "Check your email" with a kept invite that has a proof: POST /auth/verify-invite confirms the address and joins in one
    /// step (then the app takes over and the shell opens the workspace). Calls `done` with nil on success (the session is asked
    /// again), or the reason. A refusal (400: the link is not for this address, or used) drops the proof; the code and link
    /// in the email still work. False when there is nothing to try.
    func confirmWithInvite(then done: @escaping (String?) -> Void) -> Bool {
        guard let invite = pendingInvite, let proof = invite.proof, phase == .signedIn, !preview else { return false }
        call({ try $0.verifyInvite(token: invite.token, proof: proof) }) { result in
            switch result {
            case let .success(ws):
                if var kept = self.pendingInvite, kept.token == invite.token {
                    kept.proof = nil
                    kept.workspaceId = ws ?? kept.workspaceId
                    self.pendingInvite = kept
                }
                self.recheckEmail { message in done(message) }
            case let .failure(e):
                if case let .Server(status, _, _)? = e as? CoreError, status == 400, self.pendingInvite?.token == invite.token {
                    self.pendingInvite?.proof = nil
                }
                done(e is CancellationError ? nil : SessionModel.plainMessage(e))
            }
        }
        return true
    }

    /// Signed in with a confirmed address and an invite kept (ShellRouting, again when the workspace list changes): a workspace
    /// already in the list (joined at sign-up or on confirming) opens directly; otherwise the invite is looked up: still open,
    /// the Join dialog; gone (404, used) counts as joined: the list again, and the workspace opens when it is there.
    func followInvite(_ shell: Shell) {
        guard let invite = pendingInvite, phase == .signedIn, !needsEmailCheck, !preview, !followingInvite else { return }
        if invite.pageId == nil, let ws = invite.workspaceId, workspaces.contains(where: { $0.id == ws }) {
            openInvitedWorkspace(ws)
            return
        }
        guard !loading else { return } // the server's list may still bring it
        followingInvite = true
        call({ try $0.inviteInfo(token: invite.token) }) { result in
            self.followingInvite = false
            guard self.pendingInvite?.token == invite.token else { return }
            switch result {
            case let .success(info):
                if info.page == nil, self.workspaces.contains(where: { $0.id == info.workspaceId }) {
                    self.openInvitedWorkspace(info.workspaceId)
                    return
                }
                self.pendingInvite = nil
                shell.menu = nil
                shell.sheet = .joinInvite(invite.token)
            case let .failure(e):
                if e is CancellationError { return }
                self.pendingInvite = nil
                if case let .Server(status, _, _)? = e as? CoreError, status == 404 {
                    self.call({ try $0.workspaces() }) { r in
                        guard case let .success(list) = r else { return }
                        self.setWorkspaces(list)
                        self.reload()
                        if let ws = invite.workspaceId, list.contains(where: { $0.id == ws }) {
                            self.focusWorkspace(ws)
                            self.pendingLink = DeepLink(workspaceId: ws, target: .notes)
                        }
                    }
                } else {
                    shell.menu = nil
                    shell.sheet = .joinInvite(invite.token) // the dialog says what is wrong
                }
            }
        }
    }

    /// The invite's workspace is in the list: open it (no Join dialog) and forget the invite.
    private func openInvitedWorkspace(_ ws: String) {
        pendingInvite = nil
        focusWorkspace(ws)
        pendingLink = DeepLink(workspaceId: ws, target: .notes)
    }

    /// An invite was accepted: the workspace list again (its notebooks join the list), opening that workspace.
    func joined(_ a: AcceptedInvite) {
        call({ try $0.workspaces() }) { result in
            guard case let .success(list) = result else { return }
            self.setWorkspaces(list)
            if list.contains(where: { $0.id == a.workspaceId }) { self.focusWorkspace(a.workspaceId) }
            self.reload()
            self.loadShared()
        }
    }

    /// A workspace was made here: the list again, then that workspace.
    func createdWorkspace(_ id: String) {
        call({ try $0.workspaces() }) { result in
            guard case let .success(list) = result else { return }
            self.setWorkspaces(list)
            if list.contains(where: { $0.id == id }) { self.focusWorkspace(id) }
            self.reload()
        }
    }

    /// The workspace list again (a rename).
    func refreshWorkspaces() {
        call({ try $0.workspaces() }) { result in
            if case let .success(list) = result {
                self.setWorkspaces(list)
                // Names live in the trees' workspace records too.
                self.setTrees(self.workspaceTrees.compactMap { t in
                    list.first { $0.id == t.workspace.id }.map { UWWorkspaceTree(workspace: $0, tree: t.tree, roles: t.roles, onlyMe: t.onlyMe) }
                })
                self.announceRemovedWorkspaces()
            }
        }
    }

    /// You left a workspace: its notebooks and tasks go.
    func leftWorkspace(_ id: String) {
        dropWorkspace(id)
        call({ try $0.workspaces() }) { result in
            guard case let .success(list) = result else { return }
            self.setWorkspaces(list)
            if list.isEmpty { self.loadError = "No workspaces yet. Create one in Settings > Workspaces." }
            self.announceRemovedWorkspaces()
        }
    }

    /// Workspaces the core dropped from this device because the server no longer lists them (removed by someone else, or
    /// deleted; `Core.takeRemovedWorkspaces`, each returned once): forget them here and say so in the toast. Waits while no
    /// shell is there to say it.
    @discardableResult
    func announceRemovedWorkspaces() -> Set<String> {
        guard !preview, phase == .signedIn, let shell = ShellBridge.shared.shell else { return [] }
        let notices = core.takeRemovedWorkspaces()
        var lines: [String] = []
        for n in notices {
            dropWorkspace(n.workspaceId)
            if n.name.isEmpty && n.droppedChanges == 0 { continue }
            lines.append(n.droppedChanges > 0
                ? L10n.workspaceRemovedNoticeDropped(name: n.name, count: n.droppedChanges)
                : L10n.workspaceRemovedNotice(name: n.name))
        }
        // One toast at a time (a new one replaces the last): several notices share it.
        if !lines.isEmpty { shell.say(lines.joined(separator: " ")) }
        return Set(notices.map(\.workspaceId))
    }

    private func dropWorkspace(_ ws: String) {
        workspaces.removeAll { $0.id == ws }
        setTrees(workspaceTrees.filter { $0.workspace.id != ws })
        tasks.removeAll { $0.workspaceId == ws }
        membersBy[ws] = nil
        tagsBy[ws] = nil
        teamsBy[ws] = nil
        if workspaceId == ws {
            workspaceId = defaultWorkspaceId != ws ? defaultWorkspaceId : workspaces.first?.id
            if workspaceId == nil { UserDefaults.standard.removeObject(forKey: workspaceKey) }
        }
        if defaultWorkspaceId == ws { defaultWorkspaceId = workspaces.first?.id }
    }

    /// Every workspace's tree and tasks again (sync all: send what is queued, pull, draw from the store).
    func reload(then done: (() -> Void)? = nil) {
        guard !workspaces.isEmpty else {
            if phase == .signedIn && !preview && !loading { loadWorkspaces() }
            done?()
            return
        }
        loading = true
        showCachedLists()
        let list = workspaces
        let unlocked = locksOpen
        call(localFirst: true, { try $0.uwSyncAll(list, unlocked: unlocked) }) { result in
            defer { done?() }
            self.loading = false
            switch result {
            case let .success(r):
                self.showSynced(r)
                self.loadLookups()
                self.loadShared()
                self.loadLockStatus()
            case let .failure(e):
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
            }
        }
    }

    /// What a sync of every workspace brought: the lists, then each workspace's summary (gone pages, refusals, remaps).
    func showSynced(_ r: UWSyncResult) {
        if let list = r.workspaces, !list.isEmpty { setWorkspaces(list, defaultId: r.defaultWorkspaceId) }
        if !r.trees.isEmpty || workspaces.isEmpty { setTrees(r.trees) }
        keepDetails(r.details)
        tasks = r.tasks
        loadError = nil
        pendingCount = Int(r.pending.total)
        let noticed = announceRemovedWorkspaces()
        for ws in r.forgotten where !noticed.contains(ws) && (workspaces.contains(where: { $0.id == ws }) || workspaceTrees.contains(where: { $0.workspace.id == ws })) {
            let name = workspaces.first { $0.id == ws }?.name
            ShellBridge.shared.shell?.say(name.map { "The workspace “\($0)” is no longer available." } ?? "A workspace is no longer available.")
            forgetWorkspace(ws)
        }
        if let s = r.summary {
            synced(s)
            if !s.offline, let ws = workspaceId { prefetchPages(ws) }
            if !s.offline { rescueLegacyEdits() }
        }
    }

    @MainActor
    func refresh() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            reload { c.resume() }
        }
    }

    /// A list of every workspace's tasks, as the core gives it: the rows, and each task's other fields.
    fileprivate func showTasks(_ list: [TaskDetail]) {
        keepDetails(list)
        tasks = list.map(UnifiedAPI.listTask)
    }

    /// The task of a search hit: the list's own, else the one the server found (the device's list did not hold it), which
    /// then joins the list so that it can be opened, ticked and edited like any other. Nil when neither has it.
    func searchedTask(_ id: String) -> CoreTask? {
        if let t = shownTasks.first(where: { $0.id == id }) { return t }
        guard !preview, !Bdd.on, let hit = searchResults?.tasks.first(where: { $0.task.id == id }) else { return nil }
        keepDetails([hit.task])
        let task = UnifiedAPI.listTask(hit.task)
        tasks.append(task)
        return task
    }

    /// In one go, so the views read them once.
    private func keepDetails(_ list: [TaskDetail]) {
        details.merge(list.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
    }

    /// A sync changed one workspace's stored lists: show them.
    func showStored(tree: Tree?, tasks list: [CoreTask]?, workspace ws: String) {
        if let tree { replaceTree(ws, tree) }
        if let list { tasks = tasks.filter { $0.workspaceId != ws } + list }
    }

    /// The sync found the workspace gone (or this account removed from it): the core deleted what it kept for it. Forget it here.
    func forgetWorkspace(_ ws: String) {
        dropWorkspace(ws)
    }

    /// A task just made, shown at once (the list is read again soon after).
    func appendTask(_ t: CoreTask) { if !tasks.contains(where: { $0.id == t.id }) { tasks.append(t) } }

    /// After a sync that reached the server: store the documents of the workspace's pages (`Core.prefetchPages`), so they open
    /// offline even if never opened on this device. Recent and favourite pages first; up to 200 a run, in the background (never on
    /// the queues that sync or open pages). Again after 10 minutes, or at the next sync when a run was cut short.
    func prefetchPages(_ ws: String) {
        guard !preview, phase == .signedIn, !offlineRestore, pathSatisfied, !prefetching else { return }
        if let last = prefetchedAt[ws], Date().timeIntervalSince(last) < 600 { return }
        prefetching = true
        let defaults = UserDefaults.standard
        // Every favourite on the device (one list per account, across workspaces); ids of other workspaces are not this run's.
        let favourites = ((defaults.dictionary(forKey: "favouritePages") as? [String: [String]]) ?? [:]).values.flatMap { $0 }
        let first = (defaults.stringArray(forKey: "recentPages") ?? []) + favourites
        let core = self.core
        flushQueue.async { [weak self] in
            let report = try? core.prefetchPages(workspaceId: ws, first: first, maxPages: 200)
            DispatchQueue.main.async {
                guard let self else { return }
                self.prefetching = false
                guard core === self.core else { return }
                if let report, !report.offline, report.remaining == 0 {
                    self.prefetchedAt[ws] = Date()
                    // The other workspaces next.
                    if let next = self.workspaces.first(where: { self.prefetchedAt[$0.id] == nil })?.id { self.prefetchPages(next) }
                }
            }
        }
    }

    /// Every workspace's task list again.
    func refreshTasks() {
        guard !preview, !workspaces.isEmpty else { return }
        let ids = workspaces.map(\.id)
        call({ $0.uwAccountTasks(ids) }) { result in
            guard case let .success(list) = result, ids == self.workspaces.map(\.id) else { return }
            self.showTasks(list)
        }
    }

    /// Keep a task just ticked among the open ones for `TaskLinger.seconds` (a second tick in that time starts it again).
    private func linger(_ id: String) {
        let turn = (lingerTurn[id] ?? 0) + 1
        lingerTurn[id] = turn
        lingering.insert(id)
        DispatchQueue.main.asyncAfter(deadline: .now() + TaskLinger.seconds) { [weak self] in
            guard let self, self.lingerTurn[id] == turn else { return }
            self.lingerTurn[id] = nil
            self.lingering.remove(id)
        }
    }

    /// Tick or untick: shown at once, sent to the server, then the list is fetched again.
    func setDone(_ task: CoreTask, _ done: Bool) {
        let id = task.id
        if Bdd.on {
            BddStore.shared.setDone(id, done)
            return
        }
        if done, !isDone(task) { linger(id) } else if !done { lingering.remove(id) }
        pendingDone[id] = done
        call(localFirst: true, { try $0.setTaskDone(taskId: id, done: done) }) { result in
            switch result {
            case let .success(updated):
                if let i = self.tasks.firstIndex(where: { $0.id == id }) { self.tasks[i] = updated }
                // Today's "done today" counts who finished it, before the list is read again.
                if var d = self.details[id] {
                    d.done = updated.done
                    d.completedAt = updated.completedAt
                    d.completedBy = updated.done ? self.user?.id : nil
                    self.details[id] = d
                }
                self.pendingDone[id] = nil
                self.refreshTasks()
                self.refreshPending()
            case let .failure(e):
                self.pendingDone[id] = nil
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
            }
        }
    }
}

// MARK: Tasks written on pages, and the menus' data

extension SessionModel {
    /// The core's task store for a page (`Core.pageTasks`): a task line made in the editor is made on
    /// the server (with the id the engine chose), renamed and deleted there too. Nil without a server.
    func coreTasks(pageId: String) -> TaskCallbacks? {
        guard !preview, let ws = workspaceOf(page: pageId) ?? workspaceId else { return nil }
        return core.pageTasks(workspaceId: ws, pageId: pageId)
    }

    /// Pages the `[[` menu offers: newest first, with "Notebook › Section" for each.
    func pageChoices(excluding pageId: String) -> [PageChoice] {
        guard let tree else { return [] }
        let notebooks = Dictionary(uniqueKeysWithValues: tree.notebooks.map { ($0.id, $0.name) })
        let sections = Dictionary(uniqueKeysWithValues: tree.sections.map { ($0.id, $0) })
        func crumb(_ sectionId: String) -> String {
            var names: [String] = []
            var current = sections[sectionId]
            var guardCount = 0
            while let s = current, guardCount < 12 {
                names.insert(s.name, at: 0)
                if let parent = s.parentId { current = sections[parent] } else {
                    if let n = notebooks[s.notebookId] { names.insert(n, at: 0) }
                    current = nil
                }
                guardCount += 1
            }
            return names.joined(separator: " › ")
        }
        return tree.pages.filter { $0.id != pageId }
            .sorted { $0.updatedAt > $1.updatedAt }
            .map { PageChoice(id: $0.id, title: $0.title, crumb: crumb($0.sectionId)) }
    }

    /// People the `@` menu offers: the workspace's members (`Core.members`); until they are loaded (or
    /// offline), only the signed-in person.
    var people: [PageMember] {
        if !members.isEmpty {
            return members.map { PageMember(id: $0.id, name: $0.name, email: $0.email, color: $0.color) }
        }
        guard let user else { return [] }
        return [PageMember(id: user.id, name: user.name, email: user.email, color: user.color)]
    }

    /// The task list again, soon: from the device's store first (the core writes a task there when it
    /// makes it), then from the server.
    func scheduleTaskRefresh() {
        guard !preview, !workspaces.isEmpty else { return }
        taskRefreshWork?.cancel()
        let core = self.core
        let ids = workspaces.map(\.id)
        let work = DispatchWorkItem { [weak self] in
            DispatchQueue.global(qos: .utility).async {
                let cached = core.uwCachedAccountTasks(ids)
                DispatchQueue.main.async {
                    guard let self, ids == self.workspaces.map(\.id), core === self.core else { return }
                    if let cached { self.showTasks(cached) }
                    self.refreshTasks()
                    self.refreshPending()
                }
            }
        }
        taskRefreshWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }
}

// MARK: Task detail edits

extension SessionModel {
    /// Rename a task: shown at once, sent with `Core.setTaskTitle` (the server trims it).
    func rename(task: CoreTask, to title: String) {
        let id = task.id
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != task.title else { return }
        if let i = tasks.firstIndex(where: { $0.id == id }) { tasks[i].title = t }
        call({ try $0.setTaskTitle(taskId: id, title: t) }) { result in
            switch result {
            case let .success(updated):
                if let i = self.tasks.firstIndex(where: { $0.id == id }) { self.tasks[i] = updated }
            case let .failure(e):
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
                self.refreshTasks()
            }
        }
    }

    /// A task call failed: shown where the list shows errors (not for a cancelled call).
    func reportTaskError(_ e: Error) {
        if !(e is CancellationError) { loadError = CoreBridge.message(e) }
    }

    /// Tasks leave the list at once (a delete to Trash, a move away), before the server's list comes back.
    func dropFromList(_ ids: [String]) {
        tasks.removeAll { ids.contains($0.id) || ($0.parentId.map { ids.contains($0) } ?? false) }
    }

    /// Delete a task (its subtasks go with it): gone from the list at once, then `Core.deleteTask`.
    func delete(taskId id: String) {
        tasks.removeAll { $0.id == id || $0.parentId == id }
        call({ try $0.deleteTask(taskId: id) }) { result in
            if case let .failure(e) = result {
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
            }
            self.refreshTasks()
        }
    }

    /// A subtask on the same page as its parent (`Core.createTaskWith` with a parent). The text is read as a quick-add line
    /// (date, time, priority, @person), and the subtask goes to the parent's assignee unless it names someone
    /// (TaskDetail.tsx `Subtasks.add`).
    func addSubtask(to parent: CoreTask, title: String) {
        let raw = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty, let ws = parent.workspaceId.isEmpty ? workspaceId : Optional(parent.workspaceId) else { return }
        let q = parseQuickAdd(text: raw, today: SessionModel.todayString)
        let people = members(in: ws).isEmpty ? members : members(in: ws)
        let named = q.assignee.flatMap { resolveMember(mention: $0, members: people, me: shownUser?.id ?? "") }
        let parsed = q.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = NewTaskInput(
            id: nil, title: parsed.isEmpty ? raw : parsed, pageId: parent.pageId, parentId: parent.id, done: false,
            description: nil, priority: q.priority ?? 4, dueDate: q.dueDate, dueTime: q.dueTime, recurrence: nil, reminderAt: nil,
            assigneeId: named ?? parent.assigneeId, teamId: nil, tagIds: nil)
        call({ try $0.createTaskWith(workspaceId: ws, task: input) }) { result in
            switch result {
            case let .success(created):
                if !self.tasks.contains(where: { $0.id == created.id }) { self.tasks.append(created) }
                self.scheduleTaskRefresh()
            case let .failure(e):
                if !(e is CancellationError) { self.loadError = CoreBridge.message(e) }
            }
        }
    }
}

// MARK: Task fields, lookups, reminders (the full task model of the core)

extension SessionModel {
    /// Today as the core's local date, YYYY-MM-DD.
    static var todayString: String { dayString(Date()) }

    /// A date as the core's local date, YYYY-MM-DD.
    /// "Next week": the coming Monday, a week from today on a Monday (the web's `nextMonday`, TaskControls.tsx).
    static var nextMondayString: String {
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        let toMonday = (9 - cal.component(.weekday, from: today)) % 7
        return dayString(cal.date(byAdding: .day, value: toMonday == 0 ? 7 : toMonday, to: today) ?? today)
    }

    static func dayString(_ date: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    /// The open workspace's members (the `@` menu, the assignee pickers).
    var members: [WorkspaceMember] { members(in: workspaceId) }
    /// Every workspace's tags and teams (a task's chips find theirs whatever its workspace).
    var tags: [TaskTag] { workspaces.flatMap { tagsBy[$0.id] ?? [] } }
    var teams: [TaskTeam] { workspaces.flatMap { teamsBy[$0.id] ?? [] } }

    func members(in ws: String?) -> [WorkspaceMember] { ws.flatMap { membersBy[$0] } ?? [] }
    func tags(in ws: String?) -> [TaskTag] { ws.flatMap { tagsBy[$0] } ?? [] }
    func teams(in ws: String?) -> [TaskTeam] { ws.flatMap { teamsBy[$0] } ?? [] }

    /// Members, tags and teams of every workspace, or of one (the core keeps no stored copy: needs the network).
    func loadLookups(only: String? = nil) {
        guard !preview else { return }
        let ids = only.map { [$0] } ?? workspaces.map(\.id)
        guard !ids.isEmpty else { return }
        call({ core -> [(String, [WorkspaceMember], [TaskTag], [TaskTeam])] in
            var out: [(String, [WorkspaceMember], [TaskTag], [TaskTeam])] = []
            for ws in ids {
                guard let m = try? core.members(workspaceId: ws) else { continue }
                out.append((ws, m, (try? core.tags(workspaceId: ws)) ?? [], (try? core.teams(workspaceId: ws)) ?? []))
            }
            return out
        }) { result in
            guard case let .success(list) = result else { return }
            for (ws, m, t, teams) in list {
                self.membersBy[ws] = m
                self.tagsBy[ws] = t
                self.teamsBy[ws] = teams
            }
        }
    }

    /// A person by id: the open workspace's members first, then every workspace's.
    func member(_ id: String?) -> WorkspaceMember? {
        guard let id else { return nil }
        if let m = members.first(where: { $0.id == id }) { return m }
        for ws in workspaces { if let m = membersBy[ws.id]?.first(where: { $0.id == id }) { return m } }
        return nil
    }

    /// A person's name for the footer lines: a member, "a deleted user", or "someone".
    func personName(_ id: String?) -> String {
        guard let id else { return "someone" }
        if let m = member(id) { return m.name }
        if id == user?.id, let name = user?.name { return name }
        return id == "deleted-user" ? "a deleted user" : "someone"
    }

    /// Every task with all its fields (the lists carry no team): the stored copies at once, then the server's.
    func loadAllDetails() {
        guard !preview, !workspaces.isEmpty else { return }
        let ids = workspaces.map(\.id)
        if details.isEmpty { for d in core.uwCachedTaskDetails(ids) { details[d.id] = d } }
        call({ try $0.uwAccountTaskDetails(ids) }) { result in
            guard case let .success(list) = result else { return }
            for d in list { self.details[d.id] = d }
        }
    }

    /// The task with every field: the stored copy at once, then the server's.
    func loadDetail(_ id: String) {
        guard !preview, let ws = workspaceOf(task: id) ?? workspaceId else { return }
        if details[id] == nil, let cached = core.cachedTaskDetail(taskId: id) { details[id] = cached }
        call({ try $0.taskDetails(workspaceId: ws) }) { result in
            guard case let .success(list) = result else { return }
            for d in list { self.details[d.id] = d }
            // Who assigned it is only in the full copy.
            self.loadTaskPeople()
        }
        loadTaskPeople()
        loadReminders(id)
    }

    /// Show a changed task: its full copy, and the fields the list shows.
    fileprivate func merge(_ d: TaskDetail) {
        details[d.id] = d
        guard let i = tasks.firstIndex(where: { $0.id == d.id }) else { return }
        tasks[i].title = d.title
        tasks[i].description = d.description
        tasks[i].done = d.done
        tasks[i].priority = d.priority
        tasks[i].dueDate = d.dueDate
        tasks[i].dueTime = d.dueTime
        tasks[i].assigneeId = d.assigneeId
        tasks[i].assignedBy = d.assignedBy
        tasks[i].tagIds = d.tagIds
        tasks[i].completedAt = d.completedAt
        tasks[i].updatedAt = d.updatedAt
    }

    /// Show the change at once (the server's answer replaces it).
    fileprivate func showLocally(_ id: String, _ c: TaskChanges) {
        if let i = tasks.firstIndex(where: { $0.id == id }) {
            if let v = c.description { tasks[i].description = v }
            if let v = c.priority { tasks[i].priority = v }
            if let v = c.dueDate { tasks[i].dueDate = v } else if c.clearDueDate { tasks[i].dueDate = nil }
            if let v = c.dueTime { tasks[i].dueTime = v } else if c.clearDueTime { tasks[i].dueTime = nil }
            if let v = c.assigneeId { tasks[i].assigneeId = v; tasks[i].assignedBy = user?.id } else if c.clearAssignee { tasks[i].assigneeId = nil; tasks[i].assignedBy = nil }
            if let v = c.tagIds { tasks[i].tagIds = v }
        }
        guard var d = details[id] else { return }
        if let v = c.description { d.description = v }
        if let v = c.priority { d.priority = v }
        if let v = c.dueDate { d.dueDate = v } else if c.clearDueDate { d.dueDate = nil }
        if let v = c.dueTime { d.dueTime = v } else if c.clearDueTime { d.dueTime = nil }
        if let v = c.recurrence { d.recurrence = v } else if c.clearRecurrence { d.recurrence = nil }
        if let v = c.reminderAt { d.reminderAt = v } else if c.clearReminderAt { d.reminderAt = nil }
        if let v = c.assigneeId {
            d.assigneeId = v
            d.assignedBy = user?.id
        } else if c.clearAssignee {
            d.assigneeId = nil
            d.assignedBy = nil
        }
        if let v = c.teamId { d.teamId = v } else if c.clearTeam { d.teamId = nil }
        if let v = c.tagIds { d.tagIds = v }
        details[id] = d
    }

    /// Change fields of a task (`Core.updateTask`): shown at once, then sent; `failed` gets the message when it is refused.
    func update(_ id: String, _ changes: TaskChanges, failed: ((String) -> Void)? = nil) {
        showLocally(id, changes)
        call({ try $0.updateTask(taskId: id, changes: changes) }) { result in
            switch result {
            case let .success(d):
                self.merge(d)
                // A new date or a tick can move the task between lists: fetch them again soon.
                self.scheduleTaskRefresh()
            case let .failure(e):
                if e is CancellationError { return }
                failed?(CoreBridge.message(e))
                self.refreshTasks()
                self.loadDetail(id)
            }
        }
    }

    /// A tag by name (made when it doesn't exist), added to the list the sheet shows.
    func createTag(_ name: String, workspace: String? = nil, then done: @escaping (TaskTag?) -> Void) {
        guard let ws = workspace ?? workspaceId else { return done(nil) }
        call({ try $0.createTag(workspaceId: ws, name: name, color: nil) }) { result in
            if case let .success(tag) = result {
                if !(self.tagsBy[ws] ?? []).contains(where: { $0.id == tag.id }) { self.tagsBy[ws, default: []].append(tag) }
                done(tag)
            } else {
                done(nil)
            }
        }
    }

    // MARK: Reminders

    func loadReminders(_ taskId: String) {
        call({ try $0.taskReminders(taskId: taskId) }) { result in
            if case let .success(list) = result { self.reminders[taskId] = list }
        }
    }

    func addReminder(_ taskId: String, _ spec: ReminderSpec, failed: ((String) -> Void)? = nil) {
        call({ try $0.addReminder(taskId: taskId, spec: spec) }) { result in
            switch result {
            case let .success(r): self.reminders[taskId, default: []].append(r)
            case let .failure(e): if !(e is CancellationError) { failed?(CoreBridge.message(e)) }
            }
        }
    }

    func deleteReminder(_ taskId: String, _ reminderId: String, failed: ((String) -> Void)? = nil) {
        let before = reminders[taskId]
        reminders[taskId]?.removeAll { $0.id == reminderId }
        call({ try $0.deleteReminder(reminderId: reminderId) }) { result in
            if case let .failure(e) = result {
                if !(e is CancellationError) { failed?(CoreBridge.message(e)) }
                self.reminders[taskId] = before
            }
        }
    }

    // MARK: Search (the core's content search)

    /// Ask the server what the words match in page text and task descriptions, 150 ms after the last call (the web's delay).
    /// `workspaces`: the search's workspace chips (empty: every workspace).
    func search(_ query: String, workspaces chosen: [String] = []) {
        searchWork?.cancel()
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !preview, !workspaces.isEmpty, !q.isEmpty else {
            searchResults = nil
            searchedQuery = ""
            return
        }
        let list = chosen.isEmpty ? workspaces : workspaces.filter { chosen.contains($0.id) }
        let key = q + "\u{1}" + list.map(\.id).joined(separator: ",")
        let work = DispatchWorkItem { [weak self] in
            self?.call({ try $0.uwSearchAll(q, list) }) { result in
                guard let self else { return }
                switch result {
                case let .success(r):
                    self.searchResults = SearchResults(pages: r.pages.map(\.hit), tasks: r.tasks)
                    var names: [String: String] = [:]
                    for h in r.pages { names[h.hit.pageId] = h.workspaceName }
                    self.searchPageWorkspace = names
                    self.searchedQuery = q
                    self.searchedKey = key
                case .failure:
                    // Offline or refused: the title matches of the tree stay.
                    self.searchResults = nil
                    self.searchedQuery = ""
                }
            }
        }
        searchWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: work)
    }

    func clearSearch() {
        searchWork?.cancel()
        searchResults = nil
        searchedQuery = ""
    }
}

/// The core's `TokenListener`, writing to the keychain through `TokenWriter` (TokenWriter.swift, where the rules are).
final class TokenKeeper: TokenListener, @unchecked Sendable {
    private let writer: TokenWriter

    init(account: String) {
        writer = TokenWriter(write: { Keychain.write($0, account: account) }, delete: { Keychain.delete(account: account) })
    }

    func onTokenRotated(refreshToken: String) { writer.rotated(refreshToken) }
    func save(_ token: String) { writer.save(token) }
    /// The server rejected the sign-in: delete the kept token.
    func forget() { writer.forget() }
    /// This core is being replaced: write nothing more.
    func stop() { writer.stop() }
}

