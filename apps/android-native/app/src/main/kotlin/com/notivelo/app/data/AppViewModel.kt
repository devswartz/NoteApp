package com.notivelo.app.data

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.notivelo.app.edit.BoxClipboard
import com.notivelo.app.edit.EditingBox
import com.notivelo.app.edit.TextEngine
import com.notivelo.app.ui.page.PageBacklinks
import com.notivelo.app.ui.page.PageTemplates
import com.notivelo.app.ui.page.SavedTemplates
import com.notivelo.app.ink.InkOp
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSettings
import com.notivelo.app.ink.InkStrokeSpec
import com.notivelo.app.media.MediaKind
import com.notivelo.app.media.MediaSizing
import com.notivelo.app.media.PickedFile
import com.notivelo.core.PageInfo
import com.notivelo.core.ImageTarget
import com.notivelo.core.TaskChanges
import java.time.LocalDate
import com.notivelo.core.SignedIn
import com.notivelo.core.Tree
import com.notivelo.core.Workspace
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.notivelo.app.ui.pages.canEditPage
import com.notivelo.app.ui.pages.viewOnlyNotice
import com.notivelo.app.ui.tasks.canEditTask

/** Typing in the search palette waits this long before asking the core. */
const val SEARCH_DEBOUNCE_MS = 200L

/** A member change refused because this sign-in predates the identity core's member management: sign in with the core once more. */
const val REAUTH_CODE = "core_reauth_required"

/** How often an app that opened offline asks the server again. */
const val OFFLINE_RETRY_MS = 15_000L
private const val SEARCH_LIMIT = 20

/**
 * The session and the notes tree. Core calls block, so they run on [io]; results land in [state].
 * Restores the session from the stored refresh token at start (the cached workspaces and tree show at
 * once, the server's answer replaces them), signs in and out, switches workspaces.
 */
class AppViewModel(
    private val backend: Backend,
    private val store: SessionStore,
    private val io: CoroutineDispatcher = Dispatchers.IO,
    private val media: MediaHooks = NoMediaHooks,
    private val updates: UpdateSource = NoUpdateSource,
    private val today: () -> LocalDate = { LocalDate.now() },
) : ViewModel(), ShellActions {
    private val _state = MutableStateFlow(AppState(server = store.server, notebookOpen = NotebookOpen.of(store.notebookOpen), recentPages = com.notivelo.app.ui.pages.Favourites.parse(store.recentPages)))
    val state: StateFlow<AppState> = _state.asStateFlow()

    private var handle: PageHandle? = null
    override val auth = com.notivelo.app.ui.auth.AuthController(backend, store, viewModelScope, io, _state, ::enter, ::expire)
    /** Fingerprint unlock of locked notes: the device check is the activity's BiometricPrompt (set by Root). */
    private val biometric = BiometricUnlock(backend, store, DeviceBiometrics)
    override val extras = com.notivelo.app.ui.workspace.ExtrasController(backend, viewModelScope, io, _state, ::expire, { ws, page -> if (page != null) openPage(page) else reloadWorkspaces(ws) }, { viewModelScope.launch { openPageHandle(_state.value.pageId) } }, biometric)
    /** Invite links kept through sign-up and the email confirmation until their workspace opens (ui/auth/InviteController.kt). */
    val invites = com.notivelo.app.ui.auth.InviteController(backend, store, viewModelScope, io, _state, { auth.recheckVerified() }, ::focusWorkspace, ::reloadWorkspaces, { extras.openJoin(it) })

    /** An invite link opened the app (MainActivity): false when [link] is not one. */
    fun takeInvite(link: String): Boolean = invites.take(link)

    override val account = com.notivelo.app.ui.settings.AccountController(backend, store, viewModelScope, io, _state, ::expire, ::reloadWorkspaces, ::reloadTree, ::reloadTeamsAndTags, biometric, ::followLink, { refreshTasks() }, onWorkspaceLooks = ::applyWorkspaceLooks)

    /** In-app links opened from inside the app (the mention notice): the same router as links from outside (MainActivity). */
    private val links by lazy { com.notivelo.app.ui.palette.DeepLinkFollower(this) { _state.update { it.copy(notice = "You don’t have access to that workspace.") } } }

    private fun followLink(link: String) {
        val l = com.notivelo.app.ui.palette.DeepLink.parse(link) ?: return
        links.set(l)
        viewModelScope.launch { _state.first { links.onState(it) } }
    }

    override val unified = com.notivelo.app.ui.workspace.UnifiedController(backend, com.notivelo.app.ui.share.Calls(viewModelScope, io, ::expire), _state, ::focusWorkspace, ::reloadTree)

    override val pages = com.notivelo.app.ui.pages.PagesController(backend, viewModelScope, io, _state, store, { ws, t -> applyTree(ws, t, false) }, ::openPage, ::openSection, ::expire, { handle }, { _state.update { it.copy(notice = "Version restored") } }, ::useTemplate, ::reloadPage, onNotebookCreated = { id -> unified.openShare(id, justCreated = true) }, onNotebookMoved = ::notebookMoved, onTasksChanged = { refreshTasks() })

    /** The task model (data/TaskModelOps.kt): the task clipboard, the line menu, the bars. */
    override val taskModel = TaskModelController(backend, viewModelScope, io, _state, ::sayTask, { refreshTasks() }, ::withTaskLine, ::shownPage)

    /** The batch task changes on Undo/Redo (per page, and for the Tasks views), as the Mac and Windows keep them. */
    private val taskSteps = TaskHistory()

    /** The step of the last task-model change (the toast's Undo), while the toast shows it. */
    private var toastStep: TaskStep? = null

    // Where you were (NavMemory): read at sign-in (or an offline start), the Notes place put back once the tree is there. Declared
    // before init, which may already restore.
    private var navPending: NavMemory? = null
    private var navReady = false
    private var navLoaded = false

    /** Back and Forward (NavBack.kt): what this window has shown, in memory only. Declared before init, which may already record. */
    private val placeHistory: PlaceHistory = backend.placeHistory()

    /** Root has said which shell is on screen: until then a phone's first place would be recorded as a tablet's. */
    private var layoutKnown = false

    // Sync state (see "Local-first sync" below): declared before init, which may already sync.
    private var syncing = false
    private var syncLoop: Job? = null
    private var foreground = true

    /** A page made offline (the server doesn't know its id yet) that is open live; it is closed while a sync may reach the server. */
    private var localOpen: String? = null

    /** A page was opened: it leads the sidebar's Recent group from now on (kept on this device). */
    private fun visited(id: String) {
        val next = com.notivelo.app.ui.pages.Favourites.visit(_state.value.recentPages, id)
        if (next == _state.value.recentPages) return
        store.recentPages = com.notivelo.app.ui.pages.Favourites.write(next)
        _state.update { it.copy(recentPages = next) }
    }

    init {
        invites.load()
        restore()
        // A task shows its assignee whoever it is: ask for those the loaded members don't name.
        viewModelScope.launch {
            _state.map { it.peopleWanted() }.distinctUntilChanged().collect { loadTaskPeople(it) }
        }
        // A page is open live while it is the one chosen; leaving it closes the connection.
        viewModelScope.launch {
            _state.map { it.pageId }.distinctUntilChanged().collect { id ->
                if (id != null) {
                    visited(id)
                    askTaskPeople()
                }
                openPageHandle(id)
            }
        }
        // The focused workspace follows what is open: remembered for the next launch. (Saved views are above workspaces.)
        viewModelScope.launch {
            _state.map { it.workspaceId }.distinctUntilChanged().drop(1).collect { ws ->
                if (ws != null && _state.value.phase == Phase.SignedIn) store.workspaceId = ws
            }
        }
        // Where you are, kept on this device for the next launch (NavMemory), once the last place has been put back.
        viewModelScope.launch {
            _state.map { NavMemory.of(it) }.distinctUntilChanged().collect { if (navReady) saveNav(it) }
        }
        // The Notes place, kept for its workspace too (WorkspaceMemory.kt): a link to a workspace alone opens it again.
        viewModelScope.launch {
            _state.map { WsPlace.of(it) }.distinctUntilChanged().collect { shown ->
                val s = _state.value
                if (shown != null && navReady && s.phase == Phase.SignedIn) {
                    backend.rememberPlace(store.wsMemory.orEmpty(), s.user?.id, shown.workspaceId, shown.place, shown.notebookId, shown.sectionId)?.let { store.wsMemory = it }
                }
            }
        }
        // Back and Forward: each place shown is recorded; a changed tree can take places away (deleted, no longer shared).
        viewModelScope.launch {
            _state.map { HistoryKey(it.phase, NavPlaces.shown(it), it.tree, it.phoneLayout) }.distinctUntilChanged().collect { recordPlace() }
        }
        // Unlocking or relocking locked pages changes what the tasks show without a feed entry: refetch the workspace (m7-uniffi item 7).
        viewModelScope.launch {
            _state.map { it.extras.unlocked }.distinctUntilChanged().drop(1).collect { syncNow(full = true) }
        }
    }

    private suspend fun <T> blocking(block: () -> T): T = withContext(io) { block() }

    /**
     * Ask again for the assignees still unnamed: an earlier ask may have got no answer (offline), and the wanted set alone does not
     * change then. Called when a page opens and after a sync that reached the server; the core asks it only for lists not fresh.
     */
    private fun askTaskPeople() = loadTaskPeople(_state.value.peopleWanted())

    /** What this device holds first (no network), then the server for those still unnamed. */
    private fun loadTaskPeople(wanted: Map<PeopleKey, Set<String>>) {
        // An answer that arrives after sign-out (or for the next account) is dropped.
        val asker = _state.value.user?.id
        fun keep(key: PeopleKey, people: List<com.notivelo.core.TaskPerson>) =
            _state.update { if (it.user?.id == asker) it.withNamed(key, people) else it }
        for ((key, ids) in wanted) {
            viewModelScope.launch {
                val held = try { blocking { backend.cachedTaskPeople(key.workspaceId, key.pageId, ids.toList()) } } catch (e: Exception) { emptyList() }
                keep(key, held)
                val named = try { blocking { backend.taskPeople(key.workspaceId, key.pageId, ids.toList()) } } catch (e: Exception) { emptyList() }
                keep(key, named)
            }
        }
    }

    // Session

    fun restore() {
        viewModelScope.launch {
            val token = store.refreshToken
            if (token == null) {
                _state.update { it.copy(phase = Phase.SignedOut, server = store.server) }
                return@launch
            }
            try {
                val signedIn = blocking { backend.restore(store.server, token) }
                enter(signedIn)
            } catch (e: BackendError.SignedOut) {
                store.refreshToken = null
                _state.update { it.copy(phase = Phase.SignedOut, error = null) }
            } catch (e: BackendError) {
                // Keep the token: the next launch (or Retry) tries again. With a saved workspace list the app opens from it and keeps trying.
                val cached = try { blocking { backend.cachedWorkspaces() } } catch (x: Exception) { null }
                if (cached.isNullOrEmpty()) {
                    _state.update { it.copy(phase = Phase.SignedOut, error = "Can't reach the server. Check your connection.") }
                } else {
                    _state.update { it.copy(phase = Phase.SignedIn, server = store.server, error = null, offlineStart = true) }
                    loadNavMemory(null)
                    applyWorkspaces(cached)
                    showWorkspaceLooks()
                    showStored()
                    listenForSync()
                    startSyncLoop()
                    retryJob?.cancel()
                    retryJob = viewModelScope.launch {
                        while (_state.value.offlineStart && _state.value.phase == Phase.SignedIn) {
                            delay(OFFLINE_RETRY_MS)
                            if (_state.value.offlineStart) tryReconnect()
                        }
                    }
                }
            }
        }
    }

    private var retryJob: Job? = null

    /** One attempt to reach the server from an offline start: on success the session is entered as after a normal launch. */
    private suspend fun tryReconnect() {
        val token = store.refreshToken ?: return
        try {
            val signedIn = blocking { backend.restore(store.server, token) }
            _state.update { it.copy(offlineStart = false) }
            enter(signedIn)
        } catch (e: BackendError.SignedOut) {
            expire()
        } catch (e: BackendError) {
            // Still offline: the next try follows.
        }
    }

    override fun retryConnection() {
        // An offline start tries to sign in again; a session that lost the server syncs (which sends what waits).
        if (_state.value.offlineStart) viewModelScope.launch { tryReconnect() } else syncNow()
    }

    fun signIn(server: String, email: String, password: String) {
        val url = server.trim().ifEmpty { DEFAULT_SERVER }
        if (email.isBlank() || password.isEmpty()) {
            _state.update { it.copy(error = "Enter your email and password.") }
            return
        }
        if (_state.value.signingIn) return
        _state.update { it.copy(signingIn = true, error = null, server = url) }
        viewModelScope.launch {
            try {
                val signedIn = blocking { backend.signIn(url, email.trim(), password) }
                store.server = url
                enter(signedIn)
            } catch (e: BackendError.SignedOut) {
                _state.update { it.copy(signingIn = false, error = "Wrong email or password.") }
            } catch (e: BackendError.Offline) {
                _state.update { it.copy(signingIn = false, error = "Can't reach the server. Check your connection.") }
            } catch (e: BackendError) {
                _state.update { it.copy(signingIn = false, error = e.message ?: "Sign-in failed.") }
            }
        }
    }

    private var signOutJob: Job? = null

    override fun signOut() {
        if (signOutJob?.isActive == true || _state.value.signingOut != null) return
        val user = _state.value.user?.id
        signOutJob = viewModelScope.launch {
            val notice = launch {
                delay(300)
                _state.update { it.copy(signingOut = SigningOut.Syncing) }
            }
            val left = try {
                blocking { backend.prepareSignOut() }
            } finally {
                notice.cancel()
            }
            _state.update { it.copy(signingOut = null) }
            // The session ended meanwhile (or someone else signed in).
            if (_state.value.phase != Phase.SignedIn || _state.value.user?.id != user) return@launch
            if (left.count > 0) _state.update { it.copy(signingOut = SigningOut.Unsynced(left.count, left.locked)) } else endSignIn()
        }
    }

    override fun cancelSignOut() {
        _state.update { it.copy(signingOut = null) }
    }

    override fun confirmSignOut() {
        if (_state.value.signingOut !is SigningOut.Unsynced) return
        cancelSignOut()
        endSignIn()
    }

    /** Signs out now. The core keeps what the server doesn't have for this account. */
    private fun endSignIn() {
        viewModelScope.launch {
            try {
                blocking {
                    backend.listenSavedViews(null)
                    backend.stopServerEvents()
                }
            } catch (e: Exception) {
            }
            try {
                blocking { backend.signOut() }
            } catch (e: Exception) {
                // Signed out here either way.
            }
            store.refreshToken = null
            store.workspaceId = null
            store.navMemory = null
            media.forgetAll()
            resetNav()
            _state.value = AppState(phase = Phase.SignedOut, server = store.server, account = _state.value.account.signedOut(), notebookOpen = _state.value.notebookOpen, invite = _state.value.invite, phoneLayout = _state.value.phoneLayout)
        }
    }

    // Settings

    override fun openSettings() {
        _state.update { it.copy(settings = SettingsState(), membersScreen = null, taskDetailId = null, unified = it.unified.copy(settingsWs = null)) }
    }

    override fun openSettingsSection(section: SettingsSection?) {
        _state.update { s -> s.settings?.let { s.copy(settings = it.copy(section = section, notices = false)) } ?: s }
    }

    override fun showThirdPartyNotices(show: Boolean) {
        setSettings { it.copy(notices = show) }
    }

    override fun openCalendarFeed() {
        _state.update { it.copy(settings = SettingsState(section = SettingsSection.Notifications), membersScreen = null, taskDetailId = null) }
    }

    override fun closeSettings() {
        _state.update { it.copy(settings = null) }
    }

    /** The phone's back: a section to the list of sections, the list to the app. */
    override fun settingsBack() {
        _state.update { s ->
            val open = s.settings ?: return@update s
            if (open.trashedPage != null) return@update s.copy(settings = open.copy(trashedPage = null))
            if (open.notices) return@update s.copy(settings = open.copy(notices = false))
            s.copy(settings = if (open.section != null) open.copy(section = null) else null)
        }
    }

    private fun setSettings(f: (SettingsState) -> SettingsState) {
        _state.update { s -> s.settings?.let { s.copy(settings = f(it)) } ?: s }
    }

    /** Says what went wrong in the toast (the session ending signs out instead). */
    private fun report(e: BackendError) {
        when (e) {
            is BackendError.SignedOut -> expire()
            is BackendError.Offline -> _state.update { it.copy(notice = "Can't reach the server. Check your connection.") }
            is BackendError.Other -> _state.update { it.copy(notice = e.message ?: "Something went wrong.") }
        }
    }

    override fun saveProfile(name: String, color: String) {
        val s = _state.value
        val user = s.user ?: return
        if (s.settings?.saving == true) return
        val (newName, newColor) = profileChanges(user, name, color) ?: return
        setSettings { it.copy(saving = true) }
        viewModelScope.launch {
            try {
                val saved = blocking { backend.updateProfile(newName, newColor) }
                _state.update { it.copy(user = saved, notice = "Profile updated") }
                setSettings { it.copy(saving = false) }
                storeRefreshToken()
            } catch (e: BackendError) {
                setSettings { it.copy(saving = false) }
                report(e)
            }
        }
    }

    private suspend fun enter(signedIn: SignedIn) {
        store.refreshToken = blocking { backend.refreshToken() } ?: signedIn.refreshToken
        _state.update {
            it.copy(phase = Phase.SignedIn, signingIn = false, error = null, user = signedIn.user)
        }
        loadNavMemory(signedIn.user.id)
        listenForViews()
        loadWorkspaces()
        auth.flushReports()
        extras.loadShared()
        listenForSync()
        startSyncLoop()
        syncNow()
        checkForUpdate()
        account.catchUpMentions()
        invites.resume()
        // Signed in again from the Members screen ("Sign in again" with the identity core): read it again with the new session.
        if (_state.value.membersScreen != null) openMembers()
    }

    // New version (row 66)
    private var updateChecked = false

    /** Once per launch, after sign-in: read the feed and offer a newer version unless that one was closed already. A failed read says nothing. */
    private fun checkForUpdate() {
        if (updateChecked) return
        updateChecked = true
        viewModelScope.launch {
            val offer = withContext(io) { try { UpdateRules.pick(updates.feed(), updates.currentVersion) } catch (e: Exception) { null } }
            if (offer != null && store.dismissedUpdate != offer.version) _state.update { it.copy(update = offer) }
        }
    }

    override fun dismissUpdate() {
        val offer = _state.value.update ?: return
        store.dismissedUpdate = offer.version
        _state.update { it.copy(update = null) }
    }

    // Workspaces and the combined tree (unified workspaces, data/Unified.kt): every workspace's notebooks and tasks show together;
    // [AppState.workspaceId] is only the focused workspace (the one of what is open), never switched by hand.

    private suspend fun loadWorkspaces() {
        val cached = blocking { backend.cachedWorkspaces() }
        if (!cached.isNullOrEmpty()) {
            applyWorkspaces(cached)
            showWorkspaceLooks()
            showStored()
        }
        try {
            val fresh = blocking { backend.workspaces() }
            applyWorkspaces(fresh)
            refreshWorkspaceLooks()
            takeRemovedWorkspaces()
            storeRefreshToken()
        } catch (e: BackendError.SignedOut) {
            expire()
            return
        } catch (e: BackendError) {
            if (cached.isNullOrEmpty()) _state.update { it.copy(error = "Can't load your workspaces.") }
            return
        }
        loadAccount()
    }

    /** A new workspace list: the focused and default workspaces kept when still there, trees of workspaces that are gone dropped. */
    private fun applyWorkspaces(list: List<Workspace>, defaultId: String? = null) {
        _state.update { s ->
            val ids = list.map { it.id }.toSet()
            val def = listOfNotNull(defaultId, s.defaultWorkspaceId).firstOrNull { it in ids } ?: list.firstOrNull()?.id
            val focus = listOfNotNull(s.workspaceId, store.workspaceId, def).firstOrNull { it in ids } ?: list.firstOrNull()?.id
            val trees = s.workspaceTrees.mapNotNull { t -> list.firstOrNull { it.id == t.workspace.id }?.let { w -> t.copy(workspace = w) } }
            withTrees(
                s.copy(workspaces = list, defaultWorkspaceId = def, workspaceId = focus, taskWorkspaces = s.taskWorkspaces.filter { it in ids }.toSet(), ownTaskWorkspaces = s.ownTaskWorkspaces?.filter { it in ids }?.toSet(), searchWorkspaces = s.searchWorkspaces.filter { it in ids }.toSet()),
                trees, s.treeLoading,
            )
        }
    }

    /** Workspace icons, colours and the saved order (data/WorkspaceLooks.kt): the icons show, and the lists follow a changed order. */
    private fun applyWorkspaceLooks(l: WsLooks) {
        _state.update { it.copy(workspaceLooks = l.looks) }
        val now = _state.value.workspaces
        val sorted = WsLooks.inOrder(now, l.order) { it.id }
        if (sorted.map { it.id } != now.map { it.id }) applyWorkspaces(sorted)
    }

    /** The looks stored on this device, at once. */
    private suspend fun showWorkspaceLooks() {
        try { applyWorkspaceLooks(blocking { backend.cachedWorkspaceLooks() }) } catch (e: Exception) { }
    }

    /** The looks from the server, beside the rest of the launch (offline: the stored ones stay). */
    private fun refreshWorkspaceLooks() {
        viewModelScope.launch {
            try { applyWorkspaceLooks(blocking { backend.refreshWorkspaceLooks() }) } catch (e: Exception) { }
        }
    }

    /** The trees and tasks stored on this device, shown at once (before the server answers; all there is offline). */
    private suspend fun showStored() {
        val known = _state.value.workspaces
        if (_state.value.tree == null) storedAccount(known)?.let { applyAccount(it, loading = true) }
        if (_state.value.tasks.isEmpty()) storedTasks(known)?.let { applyTaskRows(it) }
    }

    private suspend fun storedAccount(known: List<Workspace>): AccountView? = try { blocking { backend.cachedAccount(known) ?: UnifiedFallback.cachedAccount(backend, known) } } catch (e: Exception) { null }
    private suspend fun storedTasks(known: List<Workspace>): List<AccountTaskRow>? = try { blocking { backend.cachedAccountTasks(emptyList(), known) ?: UnifiedFallback.cachedAccountTasks(backend, emptyList(), known) } } catch (e: Exception) { null }

    /** The combined tree and the task list from the server, then every workspace's people, teams and tags. */
    private suspend fun loadAccount() {
        val known = _state.value.workspaces
        if (_state.value.tree == null) _state.update { it.copy(treeLoading = true) }
        try {
            applyAccount(blocking { backend.account(known) ?: UnifiedFallback.account(backend, known) })
            storeRefreshToken()
        } catch (e: BackendError.SignedOut) {
            expire()
            return
        } catch (e: BackendError) {
            _state.update { it.copy(treeLoading = false) }
        }
        // No tree to put the last place in (no notebooks, or the server failed): what was stored stays for the next launch.
        if (navPending != null) {
            if (_state.value.tree != null) applyNavNotes() else { navPending = null; navReady = true }
        }
        loadTasks(emptyList())
        for (w in _state.value.workspaces) loadLookups(w.id)
        loadSavedViews()
    }

    /** The combined tree (stored or from the server): the default workspace and each workspace's tree. */
    private fun applyAccount(a: AccountView, loading: Boolean = false) {
        _state.update { s ->
            val list = s.workspaces.ifEmpty { a.trees.map { it.workspace } }
            val ids = list.map { it.id }.toSet()
            val def = a.defaultWorkspaceId?.takeIf { it in ids } ?: s.defaultWorkspaceId?.takeIf { it in ids } ?: list.firstOrNull()?.id
            val focus = listOfNotNull(s.workspaceId, store.workspaceId, def).firstOrNull { it in ids } ?: list.firstOrNull()?.id
            withTrees(s.copy(workspaces = list, defaultWorkspaceId = def, workspaceId = focus), a.trees.filter { it.workspace.id in ids }, loading)
        }
        if (navPending != null && _state.value.tree != null) applyNavNotes()
    }

    /** Show these workspaces' trees as one; keeps the open notebook, section and page when they still exist. */
    private fun withTrees(s: AppState, trees: List<WsTree>, loading: Boolean): AppState {
        val order = s.workspaces.withIndex().associate { it.value.id to it.index }
        val sorted = trees.sortedBy { order[it.workspace.id] ?: Int.MAX_VALUE }
        val map = sorted.flatMap { t -> t.tree.notebooks.map { it.id to t.workspace.id } }.toMap()
        val tree = Unified.combine(sorted) ?: return s.copy(workspaceTrees = sorted, notebookWs = map, tree = null, treeLoading = loading)
        val index = TreeIndex(tree)
        val focusTree = sorted.firstOrNull { it.workspace.id == s.workspaceId }?.tree
        val kept = index.notebook(s.notebookId)
        val notebook = kept ?: focusTree?.let { TreeIndex(it).resolveNotebook(null) } ?: index.resolveNotebook(null)
        return s.copy(
            tree = tree,
            workspaceTrees = sorted,
            notebookWs = map,
            treeLoading = loading,
            notebookId = notebook?.id,
            // The focus moves only with a notebook picked here (the old one is gone or none was open); else it stays where it was put.
            workspaceId = if (kept != null) s.workspaceId ?: map[kept.id] else notebook?.let { map[it.id] } ?: s.workspaceId,
            phoneNotebookId = s.phoneNotebookId?.takeIf { index.notebook(it) != null },
            sectionId = s.sectionId?.takeIf { index.section(it) != null },
            pageId = s.pageId?.takeIf { index.page(it) != null },
        )
    }

    /** A notebook went to workspace [to]: the focus follows it when it is the open one, then everything syncs (its tasks moved too). */
    private fun notebookMoved(id: String, to: String) {
        _state.update { s -> if (s.notebookId == id && s.workspaces.any { it.id == to }) s.copy(workspaceId = to) else s }
        syncNow()
    }

    /** Focus a workspace (deep links, invites, Settings > Workspaces): no reload, every workspace already shows. */
    override fun selectWorkspace(id: String) = focusWorkspace(id)

    override fun openWorkspacePlace(id: String): Boolean {
        val s = _state.value
        val tree = s.workspaceTrees.firstOrNull { it.workspace.id == id }?.tree ?: return false
        when (val to = backend.keptPlace(store.wsMemory.orEmpty(), s.user?.id, id, tree)) {
            is WsPlace.Page -> openPage(to.id)
            is WsPlace.Section -> openSection(to.id)
            // As when the notebook is picked on a phone: its sections, no page.
            is WsPlace.Notebook -> openPhoneNotebook(to.id)
            null -> return false
        }
        return true
    }

    fun focusWorkspace(id: String) {
        if (id == _state.value.workspaceId || _state.value.workspaces.none { it.id == id }) return
        _state.update { s ->
            val nb = s.notebookId?.takeIf { s.notebookWs[it] == id } ?: s.workspaceTrees.firstOrNull { it.workspace.id == id }?.tree?.let { TreeIndex(it).resolveNotebook(null)?.id }
            s.copy(workspaceId = id, notebookId = nb ?: s.notebookId)
        }
    }

    /** After a workspace was created, deleted or left: read the list again (and focus [select]), then every tree. */
    fun reloadWorkspaces(select: String?) {
        viewModelScope.launch {
            try {
                val fresh = blocking { backend.workspaces() }
                applyWorkspaces(fresh)
                takeRemovedWorkspaces()
                if (select != null) focusWorkspace(select)
                loadAccount()
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError) {
                report(e)
            }
        }
    }

    /** The task list (all workspaces when [ws] is empty, else those workspaces' tasks are replaced). */
    private suspend fun loadTasks(ws: List<String>) {
        val known = _state.value.workspaces
        try {
            val rows = blocking { backend.accountTasks(ws, known) ?: UnifiedFallback.accountTasks(backend, ws, known) }
            applyTaskRows(rows, ws)
        } catch (e: BackendError.SignedOut) {
            expire()
        } catch (e: BackendError) {
            // The list on screen stays.
        }
    }

    /** Show task rows; with [only] (workspace ids) the other workspaces' tasks stay as they are. */
    private fun applyTaskRows(rows: List<AccountTaskRow>, only: List<String> = emptyList()) {
        _state.update { s ->
            val kept = if (only.isEmpty()) emptyList() else s.tasks.filter { it.workspaceId !in only }
            val tasks = kept + rows.map { it.task }.filter { t -> kept.none { it.id == t.id } }
            val info = (if (only.isEmpty()) emptyMap() else s.taskInfo) + rows.associate { it.task.id to TaskInfo(it.workspaceName, it.audience) }
            s.copy(tasks = tasks, taskCounts = openTaskCounts(tasks), taskInfo = info, details = s.details + rows.mapNotNull { r -> r.detail?.let { r.task.id to it } })
        }
    }

    /** A workspace's teams, tags and people (task chips, pickers, the `@` menu). Quiet when it fails. */
    private suspend fun loadLookups(ws: String) {
        val teams = try { blocking { backend.teams(ws) } } catch (e: Exception) { null }
        val tags = try { blocking { backend.tags(ws) } } catch (e: Exception) { null }
        val people = try { blocking { backend.members(ws) } } catch (e: Exception) { null }
        _state.update { s ->
            val tb = if (teams != null) s.teamsBy + (ws to teams) else s.teamsBy
            val gb = if (tags != null) s.tagsBy + (ws to tags) else s.tagsBy
            val mb = if (people != null) s.membersBy + (ws to people) else s.membersBy
            s.copy(
                teamsBy = tb, tagsBy = gb, membersBy = mb,
                teams = tb.values.flatten().distinctBy { it.id },
                tags = gb.values.flatten().distinctBy { it.id },
                members = mb.values.flatten().distinctBy { it.id },
            )
        }
    }

    /** A workspace's teams, tags and people again (after a task was added there). */
    private suspend fun loadTaskExtras(ws: String) {
        loadLookups(ws)
    }

    /** One workspace's tree changed (a tree write, a sync): the combined tree follows. */
    private fun applyTree(id: String, tree: Tree, loading: Boolean) {
        _state.update { s ->
            val w = s.workspaceNamed(id) ?: return@update s
            val old = s.workspaceTrees.firstOrNull { it.workspace.id == id }
            withTrees(s, s.workspaceTrees.filter { it.workspace.id != id } + Unified.wsTree(w, tree, old), loading)
        }
    }

    /** The tree changed on the server (something was restored from the Trash, a grant changed): read every tree again. */
    fun reloadTree() {
        viewModelScope.launch {
            try {
                applyAccount(blocking { val k = _state.value.workspaces; backend.account(k) ?: UnifiedFallback.account(backend, k) })
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError) {
                // The old tree stays.
            }
        }
    }

    /** Teams or tags changed: read the focused workspace's lists again. */
    fun reloadTeamsAndTags() {
        val ws = _state.value.workspaceId ?: return
        viewModelScope.launch { loadLookups(ws) }
    }

    private suspend fun storeRefreshToken() {
        val token = blocking { backend.refreshToken() } ?: return
        // A session that expired meanwhile stays forgotten.
        if (_state.value.phase == Phase.SignedIn) store.refreshToken = token
    }

    private fun expire() {
        store.refreshToken = null
        // Also after the account was deleted. The next person on this device must not find this account's pictures.
        media.forgetAll()
        resetNav()
        _state.value = AppState(phase = Phase.SignedOut, server = store.server, account = _state.value.account.signedOut(), notebookOpen = _state.value.notebookOpen, invite = _state.value.invite, phoneLayout = _state.value.phoneLayout,
            error = "You were signed out. Sign in again.")
    }

    // Navigation

    /** The page a notebook opens to (Settings › "When opening a notebook"), or null for its overview. */
    private fun notebookTarget(s: AppState, id: String): com.notivelo.core.PageMeta? =
        s.tree?.let { s.notebookOpen.target(TreeIndex(it), id, s.lastPages) }

    override fun selectNotebook(id: String) {
        _state.update {
            val page = notebookTarget(it, id)
            it.copy(notebookId = id, sectionId = page?.sectionId, pageId = page?.id, membersScreen = null, workspaceId = it.notebookWs[id] ?: it.workspaceId)
        }
    }

    /** A phone always shows the notebook's sections: only tapping a page opens a page. */
    override fun openPhoneNotebook(id: String) {
        _state.update {
            it.copy(tab = Tab.Notes, phoneNotebookId = id, notebookId = id, sectionId = null, pageId = null, settings = null, membersScreen = null, workspaceId = it.notebookWs[id] ?: it.workspaceId)
        }
    }

    override fun setNotebookOpen(mode: NotebookOpen) {
        store.notebookOpen = mode.key
        _state.update { it.copy(notebookOpen = mode) }
    }

    private fun loadNavMemory(userId: String?) {
        if (navLoaded) return
        navLoaded = true
        store.lastQuickAddWs?.let { w -> _state.update { it.copy(lastQuickAddWs = w) } }
        val m = NavMemory.decode(store.navMemory)
        if (m == null || (userId != null && m.user != null && m.user != userId)) {
            navReady = true
            recordPlace()
            return
        }
        navPending = m
        _state.update { m.applyTasks(it) }
        if (_state.value.tree != null) applyNavNotes()
    }

    private fun applyNavNotes() {
        val m = navPending ?: return
        navPending = null
        _state.update { m.applyNotes(it) }
        navReady = true
        saveNav(NavMemory.of(_state.value))
        recordPlace()
    }

    private fun saveNav(m: NavMemory) {
        if (_state.value.phase != Phase.SignedIn) return
        store.navMemory = m.encode()
    }

    private fun resetNav() {
        navPending = null
        navReady = false
        navLoaded = false
        // Another account: its places are not this person's.
        placeHistory.clear()
    }

    // Back and Forward (NavBack.kt)

    /** What the recorder watches: the place, and the tree by identity (a new tree can take places away). */
    private class HistoryKey(val phase: Phase, val place: com.notivelo.core.NavPlace?, val tree: Tree?, val phone: Boolean) {
        override fun equals(other: Any?) = other is HistoryKey && phase == other.phase && place == other.place && tree === other.tree && phone == other.phone
        override fun hashCode() = place.hashCode()
    }

    /** The place on screen goes into the history (once the place of the last launch is back), and the two buttons follow. */
    private fun recordPlace() {
        val s = _state.value
        if (s.phase == Phase.SignedIn && navReady && layoutKnown) NavPlaces.shown(s)?.let(placeHistory::visit)
        historyButtons()
    }

    private fun historyButtons() {
        val s = _state.value
        val on = s.phase == Phase.SignedIn && navReady && layoutKnown
        val current = NavPlaces.shown(s)
        val gone = if (on) NavPlaces.gone(s, placeHistory.places()) else emptyList()
        val back = on && placeHistory.canGo(true, current, gone)
        val forward = on && placeHistory.canGo(false, current, gone)
        if (back != s.canGoBack || forward != s.canGoForward) _state.update { it.copy(canGoBack = back, canGoForward = forward) }
    }

    override fun goHistory(back: Boolean) {
        val s = _state.value
        if (s.phase != Phase.SignedIn || !navReady || !layoutKnown) return
        val place = placeHistory.go(back, NavPlaces.shown(s), NavPlaces.gone(s, placeHistory.places())) ?: return
        if (s.search != null) closeSearch()
        _state.update { it.copy(taskDetailId = null, membersScreen = null) }
        when (place.kind) {
            com.notivelo.core.NavKind.PAGE -> openPage(place.id)
            com.notivelo.core.NavKind.SECTION -> openSection(place.id)
            com.notivelo.core.NavKind.NOTEBOOK -> when {
                // The phone's list of notebooks.
                place.id.isEmpty() -> _state.update { it.copy(tab = Tab.Notes, settings = null, phoneNotebookId = null, sectionId = null, pageId = null) }
                s.phoneLayout -> openPhoneNotebook(place.id)
                // The tablet's notebook overview (not the page the notebook opens to: that page is its own place).
                else -> _state.update { it.copy(tab = Tab.Notes, settings = null, notebookId = place.id, sectionId = null, pageId = null, workspaceId = it.notebookWs[place.id] ?: it.workspaceId) }
            }
            com.notivelo.core.NavKind.TASKS, com.notivelo.core.NavKind.CALENDAR -> {
                val list = TaskList.entries.firstOrNull { it.name == place.id } ?: s.taskList
                // The same list keeps what it shows (a saved view, its filters); another list starts as that list does.
                if (list == s.taskList) _state.update { it.copy(tab = Tab.Tasks, settings = null) } else selectTaskList(list)
                if (s.tab != Tab.Tasks) refreshTasks()
            }
            com.notivelo.core.NavKind.SETTINGS -> openSettings()
        }
        historyButtons()
    }

    override fun setPhoneLayout(phone: Boolean) {
        _state.update { if (it.phoneLayout == phone) it else it.copy(phoneLayout = phone) }
        if (!layoutKnown) {
            layoutKnown = true
            recordPlace()
        }
    }

    override fun openSection(id: String) {
        _state.update { s ->
            val index = s.tree?.let(::TreeIndex)
            val section = index?.section(id)
            s.copy(
                tab = Tab.Notes,
                settings = null,
                membersScreen = null,
                sectionId = id,
                pageId = null,
                notebookId = section?.notebookId ?: s.notebookId,
                phoneNotebookId = section?.notebookId ?: s.phoneNotebookId,
                workspaceId = section?.notebookId?.let { s.notebookWs[it] } ?: s.workspaceId,
            )
        }
    }

    override fun openPage(id: String) {
        _state.update { s ->
            val index = s.tree?.let(::TreeIndex)
            val page = index?.page(id)
            val section = index?.section(page?.sectionId)
            s.copy(
                tab = Tab.Notes,
                settings = null,
                membersScreen = null,
                lastPages = section?.notebookId?.let { NavMemory.remember(s.lastPages, it, id) } ?: s.lastPages,
                pageId = id,
                sectionId = page?.sectionId ?: s.sectionId,
                notebookId = section?.notebookId ?: s.notebookId,
                phoneNotebookId = section?.notebookId ?: s.phoneNotebookId,
                workspaceId = section?.notebookId?.let { s.notebookWs[it] } ?: s.workspaceId,
            )
        }
    }

    /** Phone back: page to its section, a section to its parent (or the notebook), a notebook to the list. */
    override fun back() {
        _state.update { s ->
            val index = s.tree?.let(::TreeIndex)
            when {
                s.pageId != null -> s.copy(pageId = null)
                s.sectionId != null -> s.copy(sectionId = index?.section(s.sectionId)?.parentId)
                s.phoneNotebookId != null -> s.copy(phoneNotebookId = null)
                else -> s
            }
        }
    }

    /** From another area: back to the notebook, section or page you left. On Notes already: the overview. */
    override fun goNotes() {
        _state.update {
            if (it.tab != Tab.Notes) it.copy(tab = Tab.Notes, settings = null, membersScreen = null)
            else it.copy(tab = Tab.Notes, phoneNotebookId = null, sectionId = null, pageId = null, settings = null, membersScreen = null)
        }
    }

    // Tasks

    override fun goTasks() {
        _state.update { it.copy(tab = Tab.Tasks, settings = null, membersScreen = null) }
        refreshTasks()
    }

    override fun selectTaskList(list: TaskList) {
        _state.update {
            val same = it.taskList == list && it.openViewId == null && it.ownTaskWorkspaces == null
            // Another list (or leaving a saved view) starts as that list does: a saved view's conditions, sort, grouping and workspaces stay behind.
            if (same) it.copy(tab = Tab.Tasks, settings = null)
            else it.copy(
                tab = Tab.Tasks, settings = null, taskList = list, openViewId = null, taskView = com.notivelo.app.ui.tasks.TaskView.of(list),
                taskWorkspaces = it.ownTaskWorkspaces ?: it.taskWorkspaces, ownTaskWorkspaces = null,
            )
        }
    }

    override fun setEveryone(everyone: Boolean) {
        _state.update { it.copy(everyone = everyone) }
    }

    // Calendar

    override fun toggleTasksCalendar() {
        val s = _state.value
        showTasksAs(!(s.tab == Tab.Tasks && s.tasksCalendar))
    }

    /** List or calendar: part of the Tasks view (a saved view remembers it). Opens Tasks when elsewhere. */
    override fun showTasksAs(calendar: Boolean) {
        val wasTasks = _state.value.tab == Tab.Tasks
        _state.update { it.copy(tab = Tab.Tasks, tasksCalendar = calendar, settings = null, membersScreen = null, selection = emptySet(), taskSelectMode = false) }
        if (!wasTasks) refreshTasks()
    }

    override fun setCalendar(calendar: CalendarState) {
        _state.update { it.copy(calendar = calendar) }
    }

    override fun setTaskView(view: com.notivelo.app.ui.tasks.TaskView) {
        _state.update { it.copy(taskView = view) }
    }

    // Bulk select

    private var undoSteps: List<Pair<String, TaskChanges>> = emptyList()

    /** The "Text box deleted" toast's Undo: the boxes back (the page's undo) and their tasks out of the Trash (Mac audit #84). */
    private var boxUndo: (() -> Unit)? = null

    override fun toggleSelect(id: String) {
        _state.update { it.copy(selection = if (id in it.selection) it.selection - id else it.selection + id) }
    }

    override fun clearSelection() {
        _state.update { it.copy(selection = emptySet()) }
    }

    override fun startTaskSelect() {
        _state.update { it.copy(taskSelectMode = true, selection = emptySet(), taskDetailId = null) }
    }

    override fun endTaskSelect() {
        _state.update { it.copy(taskSelectMode = false, selection = emptySet()) }
    }

    override fun bulkUpdate(changes: TaskChanges, label: String) = bulkUpdateIds(com.notivelo.app.ui.tasks.BulkUndo.selectable(_state.value), changes, label)

    override fun bulkUpdateIds(ids: List<String>, changes: TaskChanges, label: String) {
        val s = _state.value
        if (ids.isEmpty()) return
        // Across workspaces (the core's bulk_set_tasks_across): one call, the edit right per task's own workspace, skips reported.
        // Tasks you can't edit are left out here too, so nothing is shown changed that the server will refuse.
        val (editable, viewOnly) = TasksAcross.partition(ids) { id -> s.tasks.firstOrNull { it.id == id }?.let { s.canEditTask(it) } ?: false }
        if (editable.isEmpty()) {
            _state.update { it.copy(selection = emptySet(), notice = BulkText.skipped(BulkSkips(viewOnly = viewOnly), null)) }
            return
        }
        // The view the change is made on, read before the server answers: by then another page may be open.
        val on = shownPage()
        viewModelScope.launch {
            val outcome = try {
                blocking { backend.bulkSetTasksAcross(editable, changes) }
            } catch (e: BackendError) {
                if (e is BackendError.SignedOut) return@launch
                _state.update { it.copy(selection = emptySet(), notice = e.message?.takeIf { m -> m.isNotBlank() } ?: "Could not change the tasks.") }
                return@launch
            }
            if (outcome == null) {
                bulkTaskByTask(editable, changes, label, viewOnly, on)
                return@launch
            }
            val skips = TasksAcross.skips(outcome).let { it.copy(viewOnly = it.viewOnly + viewOnly) }
            val changed = editable.size - outcome.skipped.size
            val fresh = outcome.result.tasks.associateBy { it.id }
            _state.update { st -> st.copy(selection = emptySet(), tasks = st.tasks.map { t -> fresh[t.id] ?: t }) }
            if (changed > 0) sayTask(BulkText.done(label, changed, skips, null), outcome.result.undo, on) { backend.bulkSetTasksAcross(editable, changes)?.result?.undo }
            else sayTask(BulkText.skipped(skips, null), null, on, null)
            refreshTasks()
        }
    }

    /**
     * Older servers and the look scenes: each task written on its own. The reversed changes are one step on the Undo of the view it
     * was made on ([on]), which the toast's Undo takes too; Redo writes the changes again.
     */
    private fun bulkTaskByTask(ids: List<String>, changes: TaskChanges, label: String, viewOnly: Int, on: String?) {
        val s = _state.value
        val steps = ids.mapNotNull { id -> s.tasks.firstOrNull { it.id == id }?.let { id to com.notivelo.app.ui.tasks.BulkUndo.reverse(it, changes) } }
        undoSteps = emptyList()
        boxUndo = null
        toastStep = keepStep(
            on,
            back = {
                for ((id, c) in steps) updateTask(id, c)
                null
            },
            again = {
                for (id in ids) updateTask(id, changes)
                null
            },
        )
        _state.update { it.copy(selection = emptySet(), undoLabel = BulkText.done(label, ids.size, BulkSkips(viewOnly = viewOnly), null)) }
        for (id in ids) updateTask(id, changes)
    }

    override fun moveToTomorrow(id: String, day: String) {
        val before = _state.value.tasks.firstOrNull { it.id == id } ?: return
        if (before.locked) return
        val changes = TaskChanges(dueDate = day)
        toastStep = null
        boxUndo = null
        undoSteps = listOf(id to com.notivelo.app.ui.tasks.BulkUndo.reverse(before, changes))
        _state.update { it.copy(undoLabel = com.notivelo.app.ui.tasks.BulkUndo.MOVED_TO_TOMORROW) }
        updateTask(id, changes)
    }

    override fun bulkDelete() {
        val ids = com.notivelo.app.ui.tasks.BulkUndo.selectable(_state.value)
        _state.update { it.copy(selection = emptySet()) }
        for (id in ids) deleteTask(id)
    }

    override fun undoBulk() {
        val steps = undoSteps
        undoSteps = emptyList()
        val st = toastStep
        toastStep = null
        val bu = boxUndo
        boxUndo = null
        _state.update { it.copy(undoLabel = null) }
        if (st != null) takeBack(st)
        if (bu != null) bu()
        for ((id, c) in steps) updateTask(id, c)
    }

    override fun clearUndo() {
        // The toast goes; its step stays on Undo/Redo.
        undoSteps = emptyList()
        toastStep = null
        boxUndo = null
        _state.update { it.copy(undoLabel = null) }
    }

    /**
     * A task-model toast: with Undo when there is something to take back, else a plain notice. The change is then one step on Undo/Redo
     * too (the page's on a note, the Tasks views' elsewhere), and [again] makes it once more.
     */
    private fun sayTask(text: String, undo: com.notivelo.core.TaskUndo?, on: String?, again: (() -> com.notivelo.core.TaskUndo?)?) {
        if (text.isEmpty()) return
        if (undo == null || undo is com.notivelo.core.TaskUndo.Nothing) {
            _state.update { it.copy(notice = text) }
            return
        }
        undoSteps = emptyList()
        toastStep = keepTaskStep(undo, again, on)
        boxUndo = null
        _state.update { it.copy(undoLabel = text) }
    }

    /** The page on screen with its live handle (null on the Tasks and Calendar views): whose Undo a task change goes on. */
    private fun shownPage(): String? {
        val s = _state.value
        return if (s.tab == Tab.Notes && handle != null && s.pageId != null && s.page?.pageId == s.pageId) s.pageId else null
    }

    /**
     * Put a batch task change on the Undo of the view it was made on ([on]: its page, null on the Tasks views; read when the change is
     * made, not when the server answers). On a page it takes a number from the page's counter, so it is ordered with typing, ink and boxes.
     */
    private fun keepTaskStep(undo: com.notivelo.core.TaskUndo, again: (() -> com.notivelo.core.TaskUndo?)?, on: String?): TaskStep {
        var token: com.notivelo.core.TaskUndo? = undo
        suspend fun call(work: () -> Unit): String? {
            val error = try {
                blocking { work() }
                null
            } catch (e: BackendError) {
                if (e is BackendError.SignedOut) null else e.message?.takeIf { it.isNotBlank() } ?: "Could not change the tasks."
            }
            refreshTasks()
            return error
        }
        val makeAgain: suspend () -> String? = { call { again?.let { make -> token = make() } } }
        return keepStep(on, back = { token?.let { t -> call { backend.undoTasks(t) } } }, again = if (again == null) null else makeAgain)
    }

    /** The same for any way back and again. A page that is no longer the one on screen keeps the step to itself: it is not another view's to undo. */
    private fun keepStep(pid: String?, back: suspend () -> String?, again: (suspend () -> String?)?): TaskStep {
        val step = taskSteps.record(pid ?: "", back = back, again = again, failed = { msg -> _state.update { it.copy(notice = msg) } })
        val h = if (pid != null && pid == shownPage()) handle else null
        if (pid != null && h != null) {
            viewModelScope.launch {
                step.stamp = blocking { try { h.markUndoStep(true) } catch (e: Exception) { 0L } }
                refreshFlags(pid)
            }
        }
        return step
    }

    /** A toast's Undo of [step]: on top of its Undo it moves to Redo (it can be made again); under newer steps it is taken out where it is. */
    private fun takeBack(step: TaskStep) {
        if (step.undone) return
        val pid = step.scope.takeIf { it.isNotEmpty() }
        val h = if (pid != null && pid == shownPage()) handle else null
        viewModelScope.launch {
            val run = if (taskSteps.top(step.scope, false) !== step) {
                taskSteps.takeOut(step)
            } else {
                if (h != null) step.stamp = blocking { try { h.markUndoStep(false) } catch (e: Exception) { 0L } }
                taskSteps.step(step.scope, false)
            }
            if (pid != null && h != null) refreshFlags(pid)
            run?.invoke()
        }
    }

    override fun undoTasks() = stepTasks(false)

    override fun redoTasks() = stepTasks(true)

    private fun stepTasks(redo: Boolean) {
        val run = taskSteps.step("", redo) ?: return
        // The toast of a step that was just taken back has nothing left to undo.
        if (toastStep?.undone == true) {
            toastStep = null
            _state.update { it.copy(undoLabel = null) }
        }
        viewModelScope.launch { run() }
    }

    /** The task change on the open page that undo (or redo) takes before anything of the page's own (off the main thread). */
    private fun pageTaskStep(pid: String, h: PageHandle, undo: Boolean): TaskStep? = try {
        TaskHistory.pageStep(taskSteps, pid, undo, h.undoStamp(!undo)) { h.redoStands(it) }
    } catch (e: Exception) {
        null
    }

    /**
     * Run [work] on the box holding task line [id] on the open page: the box being edited, else each box opened in turn until one holds
     * it. The line menu's "Add subtask" keeps that box open for editing (the new subtask's title takes the keyboard).
     */
    private fun withTaskLine(id: String, work: (TextEngine) -> Unit) {
        val s = _state.value
        val pid = s.pageId ?: return
        val h = handle ?: return
        val ed = s.page?.editing
        if (ed != null && id in ed.engine.boxTaskIds()) {
            if (!com.notivelo.app.edit.EditorFocus.editTaskLine(id, work)) work(ed.engine)
            editPage(pid) { it.copy(rev = it.rev + 1) }
            viewModelScope.launch { refreshFlags(pid) }
            return
        }
        val task = s.tasks.firstOrNull { it.id == id }
        val ws = task?.workspaceId?.takeIf { it.isNotEmpty() } ?: s.workspaceId ?: return
        val info = s.page?.info ?: return
        val boxes = (listOfNotNull(task?.boxId) + com.notivelo.app.ui.page.PageLayout.withDefault(info.boxes, info.content).map { it.id }).distinct().filter { it != ed?.boxId }
        viewModelScope.launch {
            for (b in boxes) {
                val e = try { blocking { h.openEditor(b, ws) } } catch (x: Exception) { continue }
                if (id !in e.boxTaskIds()) {
                    blocking { try { e.close() } catch (x: Exception) { } }
                    continue
                }
                work(e)
                if (_state.value.pageId == pid && handle === h && e.render().focusTaskId != null) {
                    // A new subtask line: edit that box, its title has the keyboard.
                    val old = _state.value.page?.editing
                    editPage(pid) { it.copy(editing = EditingBox(b, e), rev = it.rev + 1) }
                    if (old != null) blocking { try { old.engine.close() } catch (x: Exception) { } }
                } else {
                    blocking { try { e.close() } catch (x: Exception) { } }
                }
                refreshFlags(pid)
                return@launch
            }
        }
    }

    override fun addQuickTaskWith(text: String, dueDate: String?, extras: com.notivelo.app.ui.tasks.QuickExtras, another: Boolean) {
        val s = _state.value
        // Opened on a page (Q, the palette): the task goes on that page, in its workspace, and follows the page's audience.
        val pageId = s.quickAdd?.pageId?.takeIf { s.workspaceOfPage(it) != null }
        // A standalone task: the workspace picked in the sheet, else the single workspace chip, else the default workspace.
        val ws = pageId?.let { s.workspaceOfPage(it) } ?: extras.workspaceId?.takeIf { w -> s.workspaces.any { it.id == w } } ?: s.newTaskWorkspaceId ?: return
        val me = s.user?.id ?: return
        if (text.isBlank()) return
        // The group's values (team, tags by name; the assignee if a member there) carry over into the target workspace.
        val extras = extras.inWorkspace(ws, s)
        val team = extras.teamId.takeIf { extras.audience == com.notivelo.core.TaskAudience.TEAM }
        val audience = if (extras.audience == com.notivelo.core.TaskAudience.TEAM && team == null) com.notivelo.core.TaskAudience.PRIVATE else extras.audience
        viewModelScope.launch {
            try {
                val made = if (pageId != null) {
                    blocking { backend.quickAdd(ws, text.trim(), today().toString(), me, dueDate, pageId) }
                } else {
                    blocking { backend.quickAddFor(ws, text.trim(), today().toString(), me, dueDate, null, audience, team) }
                }
                // "Add another" (Ctrl+Enter) keeps the dialog open for the next one.
                if (pageId == null) store.lastQuickAddWs = ws
                _state.update {
                    it.copy(
                        lastQuickAddWs = if (pageId == null) ws else it.lastQuickAddWs,
                        quickAdd = if (another) it.quickAdd else null,
                        taskInfo = if (pageId != null) it.taskInfo else it.taskInfo + (made.id to TaskInfo(it.workspaceNamed(ws)?.name.orEmpty(), audience)),
                    )
                }
                setTasks { list -> list + made }
                // Saving the group's values brings the full record; without any, read it (who made it, its team: what is mine, Done today).
                extras.changesFor(made)?.let { updateTask(made.id, it) } ?: refreshTasks()
                loadTaskExtras(ws)
            } catch (e: BackendError) {
                _state.update { it.copy(quickAdd = null, notice = "Could not add the task.") }
            }
        }
    }

    // Reminders and new tags (task detail)

    override fun loadReminders(taskId: String) {
        viewModelScope.launch {
            try {
                val list = blocking { backend.taskReminders(taskId) }
                _state.update { it.copy(reminders = it.reminders + (taskId to list)) }
            } catch (e: BackendError) {
            }
        }
    }

    override fun addReminder(taskId: String, minutesBefore: Int) {
        viewModelScope.launch {
            try {
                val made = blocking { backend.addReminder(taskId, com.notivelo.core.ReminderSpec.Before(minutesBefore.toUInt())) }
                _state.update { it.copy(reminders = it.reminders + (taskId to (it.reminders[taskId].orEmpty() + made))) }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not add the reminder.") }
            }
        }
    }

    override fun deleteReminder(taskId: String, reminderId: String) {
        val before = _state.value.reminders[taskId].orEmpty()
        _state.update { it.copy(reminders = it.reminders + (taskId to before.filter { r -> r.id != reminderId })) }
        viewModelScope.launch {
            try {
                blocking { backend.deleteReminder(reminderId) }
            } catch (e: BackendError) {
                _state.update { it.copy(reminders = it.reminders + (taskId to before), notice = "Could not remove the reminder.") }
            }
        }
    }

    override fun createTag(taskId: String, name: String) {
        val s = _state.value
        val clean = name.trim().removePrefix("#").trim()
        if (clean.isEmpty()) return
        val task = s.tasks.firstOrNull { it.id == taskId } ?: return
        // Tags belong to the task's workspace.
        val ws = task.workspaceId.ifEmpty { s.workspaceId ?: return }
        val existing = s.tagsIn(ws).firstOrNull { it.name.equals(clean, ignoreCase = true) }
        if (existing != null) {
            if (existing.id !in task.tagIds) updateTask(taskId, TaskChanges(tagIds = task.tagIds + existing.id))
            return
        }
        viewModelScope.launch {
            try {
                val tag = blocking { backend.createTag(ws, clean, com.notivelo.app.ui.tasks.TagColors.next(s.tagsIn(ws).size)) }
                _state.update { it.copy(tags = it.tags + tag, tagsBy = it.tagsBy + (ws to (it.tagsBy[ws].orEmpty() + tag))) }
                val now = _state.value.tasks.firstOrNull { it.id == taskId } ?: return@launch
                updateTask(taskId, TaskChanges(tagIds = now.tagIds + tag.id))
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not create the tag.") }
            }
        }
    }

    // Saved views above workspaces (core saved_views; docs/rewrite/tasks-workspaces-calendar.md): every personal view and every shared
    // view are read once (empty ids = all workspaces); the lists show a shared view only while its workspace is in the filter.

    /** The core tells us when views changed elsewhere (the events socket); then they are read again. */
    private suspend fun listenForViews() {
        try {
            blocking {
                backend.listenSavedViews { viewModelScope.launch { loadSavedViews() } }
                backend.startServerEvents()
            }
        } catch (e: Exception) {
        }
    }

    private suspend fun loadSavedViews() {
        if (_state.value.savedViews.isEmpty()) {
            val stored = try { blocking { backend.cachedSavedViews(emptyList()) } } catch (e: Exception) { null }
            if (stored != null) _state.update { it.copy(savedViews = stored.sortedBy { v -> v.position }) }
        }
        try {
            val views = blocking { backend.savedViews(emptyList()) }.sortedBy { it.position }
            _state.update { it.copy(savedViews = views) }
        } catch (e: BackendError) {
        }
    }

    override fun openSavedView(id: String) {
        val v = _state.value.savedViews.firstOrNull { it.id == id } ?: return
        _state.update {
            // A view opens on its own list (Today, My Tasks, ...) and with its workspaces (a view whose workspaces are gone has your own chips; the screen asks to pick again),
            // as a list or a calendar (week or month).
            val scope = TasksAcross.filterOf(v, it.workspaces)
            it.copy(
                tab = Tab.Tasks, taskList = com.notivelo.app.ui.tasks.ViewQuery.baseOf(v.queryJson), openViewId = id, everyone = false, settings = null, membersScreen = null, selection = emptySet(),
                taskView = com.notivelo.app.ui.tasks.ViewQuery.decode(v.queryJson),
                taskWorkspaces = scope ?: it.ownTaskWorkspaces ?: it.taskWorkspaces,
                ownTaskWorkspaces = if (scope == null) null else it.ownTaskWorkspaces ?: it.taskWorkspaces,
                tasksCalendar = v.presentation == com.notivelo.core.SavedViewPresentation.CALENDAR,
                calendar = if (v.presentation == com.notivelo.core.SavedViewPresentation.CALENDAR) it.calendar.copy(mode = with(TasksAcross) { v.calendarMode.toMode() }) else it.calendar,
            )
        }
    }

    private fun presentationOf(s: AppState) =
        if (s.tasksCalendar) com.notivelo.core.SavedViewPresentation.CALENDAR else com.notivelo.core.SavedViewPresentation.LIST

    private fun modeOf(s: AppState) = if (s.tasksCalendar) with(TasksAcross) { s.calendar.mode.toSaved() } else null

    override fun saveView(name: String, shareIn: String?) {
        val s = _state.value
        if (name.isBlank()) return
        val query = com.notivelo.app.ui.tasks.ViewQuery.encode(s.taskView, s.taskList)
        val scope = TasksAcross.scopeOf(s.taskWorkspaces, s.workspaces)
        viewModelScope.launch {
            try {
                var made = blocking { backend.createSavedView(name.trim().take(60), query, scope, presentationOf(s), modeOf(s)) }
                if (shareIn != null) {
                    made = blocking { backend.updateSavedView(made.id, com.notivelo.core.SavedViewChanges(shareInWorkspace = shareIn)) }
                }
                val view = made
                _state.update {
                    it.copy(
                        savedViews = it.savedViews.filter { v -> v.id != view.id } + view, openViewId = view.id, tab = Tab.Tasks, taskList = s.taskList, taskView = s.taskView,
                        taskWorkspaces = TasksAcross.filterOf(view, it.workspaces) ?: it.taskWorkspaces,
                    )
                }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not save the view.") }
            }
        }
    }

    override fun updateSavedView(id: String) {
        val s = _state.value
        val v = s.savedViews.firstOrNull { it.id == id } ?: return
        val query = com.notivelo.app.ui.tasks.ViewQuery.encode(s.taskView, com.notivelo.app.ui.tasks.ViewQuery.baseOf(v.queryJson))
        // What is on screen: the query, the workspaces (personal views only; a shared one's is its workspace), list or calendar.
        val changes = com.notivelo.core.SavedViewChanges(
            queryJson = query,
            workspaceIds = if (v.sharedWorkspaceId == null) TasksAcross.scopeOf(s.taskWorkspaces, s.workspaces) else null,
            presentation = presentationOf(s),
            calendarMode = modeOf(s),
            clearCalendarMode = !s.tasksCalendar && v.calendarMode != null,
        )
        writeView(id, changes, "Could not update the view.")
    }

    override fun pickViewWorkspaces(id: String, workspaceIds: Set<String>) {
        val s = _state.value
        val scope = TasksAcross.scopeOf(workspaceIds, s.workspaces)
        _state.update { it.copy(taskWorkspaces = workspaceIds.filter { w -> it.workspaces.any { x -> x.id == w } }.toSet().takeIf { scope.isNotEmpty() } ?: emptySet()) }
        writeView(id, com.notivelo.core.SavedViewChanges(workspaceIds = scope), "Could not update the view.")
    }

    private fun writeView(id: String, changes: com.notivelo.core.SavedViewChanges, failure: String) {
        viewModelScope.launch {
            try {
                val saved = blocking { backend.updateSavedView(id, changes) }
                _state.update { st -> st.copy(savedViews = st.savedViews.map { if (it.id == id) saved else it }) }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = failure) }
            }
        }
    }

    override fun saveViewOrder(id: String, order: List<String>) {
        val v = _state.value.savedViews.firstOrNull { it.id == id } ?: return
        val kept = order.take(com.notivelo.app.ui.tasks.ManualOrder.MAX)
        // The stored query with sort "manual" and the order; every other field (base, showCompleted, unknown ones) kept.
        val query = com.notivelo.app.ui.tasks.ViewQuery.withOrder(v.queryJson, kept) ?: return
        _state.update { st ->
            st.copy(
                savedViews = st.savedViews.map { if (it.id == id) it.copy(queryJson = query) else it },
                openViewId = id,
                taskView = st.taskView.copy(sort = com.notivelo.app.ui.tasks.TaskSort.Manual, order = kept),
            )
        }
        writeView(id, com.notivelo.core.SavedViewChanges(queryJson = query), "Could not save the order.")
    }

    override fun deleteSavedView(id: String) {
        val before = _state.value.savedViews
        if (before.none { it.id == id }) return
        _state.update { st -> st.copy(savedViews = st.savedViews.filter { it.id != id }, openViewId = if (st.openViewId == id) null else st.openViewId) }
        viewModelScope.launch {
            try {
                blocking { backend.deleteSavedView(id) }
            } catch (e: BackendError) {
                _state.update { it.copy(savedViews = before, notice = "Could not delete the view.") }
            }
        }
    }

    override fun openTask(id: String?) {
        _state.update { it.copy(taskDetailId = id) }
    }

    /** The toast went: the [AppState.notice] if one shows, else the removed-workspace notice it showed (the next one follows). */
    override fun clearNotice() {
        _state.update { if (it.notice == null && it.removedWorkspaces.isNotEmpty()) it.copy(removedWorkspaces = it.removedWorkspaces.drop(1)) else it.copy(notice = null) }
    }

    /**
     * Workspaces the core dropped from the device since the last look (the server no longer lists them): queued for the toast, one
     * each (a nameless one with nothing discarded says nothing). True when there were any.
     */
    private suspend fun takeRemovedWorkspaces(): Boolean {
        val removed = try { blocking { backend.takeRemovedWorkspaces() } } catch (e: Exception) { emptyList() }
        val shown = removed.filter { it.name.isNotBlank() || it.droppedChanges > 0 }
        if (shown.isNotEmpty()) _state.update { it.copy(removedWorkspaces = it.removedWorkspaces + shown) }
        return removed.isNotEmpty()
    }

    private fun refreshTasks() {
        if (_state.value.workspaces.isEmpty()) return
        viewModelScope.launch { loadTasks(emptyList()) }
    }

    /** A task ticked just now keeps its row on the Tasks lists for a moment (the web's `lingering`, 1.4 s). */
    private fun linger(id: String) {
        _state.update { it.copy(lingering = it.lingering + id) }
        viewModelScope.launch {
            delay(com.notivelo.app.ui.tasks.Linger.MILLIS)
            _state.update { it.copy(lingering = it.lingering - id) }
        }
    }

    /** Ticks a task at once and asks the server; a refusal puts it back and says so. */
    override fun toggleTask(id: String) {
        val before = _state.value.tasks.firstOrNull { it.id == id } ?: return
        if (before.locked) return
        val beforeDetail = _state.value.details[id]
        val done = !before.done
        setTasks { it.withDone(id, done, java.time.Instant.now().toString()) }
        if (done) linger(id)
        // The web's "Task completed" toast with Undo (not for repeating tasks, which move on to their next date).
        val offerUndo = done && _state.value.details[id]?.recurrence == null
        if (offerUndo) {
            undoSteps = listOf(id to TaskChanges(done = false))
            boxUndo = null
            _state.update { it.copy(undoLabel = "Task completed") }
        }
        viewModelScope.launch {
            try {
                val saved = blocking { backend.setTaskDone(id, done) }
                setTasks { list -> list.map { if (it.id == id) saved else it } }
                // The server completes a done task's open subtasks with it (and reopens a repeating task's): read them again,
                // so they show as the server has them without a reload (the web hears of them from the server).
                if (_state.value.tasks.any { it.parentId == id }) loadTasks(emptyList())
            } catch (e: BackendError) {
                setTasks { list -> list.map { if (it.id == id) before else it } }
                if (offerUndo) undoSteps = emptyList()
                _state.update {
                    it.copy(
                        details = if (beforeDetail != null) it.details + (id to beforeDetail) else it.details,
                        notice = "Could not update the task.", undoLabel = if (offerUndo) null else it.undoLabel,
                    )
                }
            }
        }
    }

    /** Shows the change at once, sends it, and keeps the server's answer; a refusal puts the task back and says so. */
    override fun updateTask(id: String, changes: TaskChanges) {
        val s = _state.value
        val before = s.tasks.firstOrNull { it.id == id } ?: return
        if (before.locked) return
        val beforeDetail = s.details[id]
        val c = TaskEdit.complete(changes, before.dueDate, today()) { rule, from -> backend.firstOccurrence(rule, from) }
        setTasks { list -> list.map { if (it.id == id) it.with(c) else it } }
        if (beforeDetail != null) _state.update { it.copy(details = it.details + (id to (it.details[id] ?: beforeDetail).with(c))) }
        viewModelScope.launch {
            try {
                val saved = blocking { backend.updateTask(id, c) }
                setTasks { list -> list.map { if (it.id == id) saved.toTask() else it } }
                _state.update { it.copy(details = it.details + (id to saved)) }
            } catch (e: BackendError) {
                setTasks { list -> list.map { if (it.id == id) before else it } }
                _state.update { st -> st.copy(details = if (beforeDetail != null) st.details + (id to beforeDetail) else st.details, notice = "Could not update the task.") }
            }
        }
    }

    /** Deletes a task (its subtasks go with it): gone from the lists at once, back with a message if the server refuses. */
    override fun deleteTask(id: String) {
        val s = _state.value
        val before = s.tasks
        val detailsBefore = s.details
        if (before.none { it.id == id }) return
        setTasks { list -> list.filter { it.id != id && it.parentId != id } }
        _state.update { it.copy(details = it.details - id, taskDetailId = if (it.taskDetailId == id) null else it.taskDetailId) }
        viewModelScope.launch {
            try {
                blocking { backend.deleteTask(id) }
            } catch (e: BackendError) {
                setTasks { before }
                _state.update { it.copy(details = detailsBefore, notice = "Could not delete the task.") }
            }
        }
    }

    override fun addSubtask(parentId: String, title: String) {
        val s = _state.value
        val parent = s.tasks.firstOrNull { it.id == parentId } ?: return
        val ws = parent.workspaceId.ifEmpty { s.workspaceId ?: return }
        if (title.isBlank()) return
        val me = s.user?.id.orEmpty()
        viewModelScope.launch {
            try {
                // A quick-add line; no @person: the parent's assignee (the web's Subtasks).
                val made = blocking { backend.createSubtask(ws, parentId, parent.pageId, title.trim(), today().toString(), me, parent.assigneeId) }
                setTasks { list -> list + made }
                refreshTasks()
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not add the subtask.") }
            }
        }
    }

    override fun newTask(dueDate: String?) {
        _state.update { it.copy(quickAdd = QuickAddState(dueDate, pageId = quickAddPage(it))) }
    }

    override fun newTaskIn(group: QuickAddState) {
        _state.update { it.copy(quickAdd = group.copy(pageId = null)) }
    }

    /** The page on screen that a new task goes on (the web's `openQuickAdd({ pageId })`): none off Notes, or on a page you only view. */
    private fun quickAddPage(s: AppState): String? {
        if (s.tab != Tab.Notes || s.settings != null || s.membersScreen != null) return null
        return s.pageId?.takeIf { id -> s.tree?.pages?.any { it.id == id } == true && s.canEditPage(id) }
    }

    override fun closeQuickAdd() {
        _state.update { it.copy(quickAdd = null) }
    }

    override fun newTaskFrom(text: String) {
        _state.update { it.copy(search = null, quickAdd = QuickAddState(text = text)) }
    }

    override fun saveSharedNote(title: String, bodyJson: String?) {
        val ws = _state.value.workspaceId ?: return
        val section = _state.value.tree?.let { com.notivelo.app.system.ShareIntake.inboxSection(it) }
        if (section == null) {
            _state.update { it.copy(notice = "There is no section to save the note in.") }
            return
        }
        viewModelScope.launch {
            try {
                val id = blocking { backend.createPage(section, title) }
                try {
                    applyTree(ws, blocking { backend.treeAfterWrite(ws) }, loading = false)
                    refreshPending()
                } catch (e: BackendError.SignedOut) {
                    throw e
                } catch (e: BackendError) {
                }
                openPage(id)
                if (bodyJson != null) {
                    // The page's live handle comes once it is open: then the text goes in as one wide box (a document template).
                    val h = kotlinx.coroutines.withTimeoutOrNull(20_000) {
                        while (!(_state.value.page?.pageId == id && handle != null)) delay(100)
                        handle
                    }
                    if (h != null && _state.value.pageId == id) {
                        try {
                            blocking { h.insertTemplateContent(bodyJson, "document", "", "") }
                            reloadPage(id)
                        } catch (e: Exception) {
                            _state.update { it.copy(notice = "The note was made, but its text could not be added.") }
                            return@launch
                        }
                    }
                }
                _state.update { it.copy(notice = "Saved to Inbox") }
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError) {
                _state.update { it.copy(notice = if (e is BackendError.Offline) "You're offline. The note was not saved." else e.message ?: "Could not save the note.") }
            }
        }
    }

    // Search

    private var searchJob: Job? = null

    override fun openSearch() {
        _state.update { it.copy(search = SearchState(), taskDetailId = null) }
    }

    override fun closeSearch() {
        searchJob?.cancel()
        _state.update { it.copy(search = null) }
    }

    /** Types into the palette: the core is asked once typing pauses for [SEARCH_DEBOUNCE_MS]; an answer for an older query is dropped. */
    override fun setSearchQuery(query: String) {
        val known = _state.value.workspaces
        if (known.isEmpty()) return
        if (_state.value.search == null) return
        val chips = _state.value.searchWorkspaces.toList()
        searchJob?.cancel()
        val q = query.trim()
        _state.update { s -> s.search?.let { s.copy(search = it.copy(query = query, results = if (q.isEmpty()) null else it.results, busy = q.isNotEmpty())) } ?: s }
        if (q.isEmpty()) return
        searchJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            try {
                val found = blocking { backend.searchAll(q, chips, SEARCH_LIMIT, known) ?: UnifiedFallback.searchAll(backend, q, chips, SEARCH_LIMIT, known) }
                _state.update { s ->
                    val now = s.search
                    if (now != null && now.query.trim() == q && s.searchWorkspaces.toList() == chips) s.copy(search = now.copy(results = found.results, busy = false, pageWorkspace = found.pageWorkspace)) else s
                }
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError) {
                // Without a connection the title matches found on the device stay listed, and nothing is said (the web is silent too).
                val notice = if (e is BackendError.Offline) null else "Could not search."
                _state.update { s -> s.copy(search = s.search?.takeIf { it.query.trim() == q }?.copy(busy = false) ?: s.search, notice = notice ?: s.notice) }
            }
        }
    }

    /** The search palette's workspace chips (empty: all): the search runs again. */
    override fun setSearchWorkspaces(ids: Set<String>) {
        _state.update { it.copy(searchWorkspaces = ids) }
        _state.value.search?.let { setSearchQuery(it.query) }
    }

    /** The task views' workspace chips (empty: all workspaces). */
    override fun setTaskWorkspaces(ids: Set<String>) {
        _state.update { it.copy(taskWorkspaces = ids, selection = emptySet()) }
    }

    /** Settings > Workspaces "Default": shown at once, then saved on the server; a refusal puts it back. */
    override fun setDefaultWorkspace(id: String) {
        val before = _state.value.defaultWorkspaceId
        if (before == id) return
        _state.update { it.copy(defaultWorkspaceId = id) }
        viewModelScope.launch {
            try {
                blocking { backend.setDefaultWorkspace(id) }
            } catch (e: BackendError) {
                _state.update { it.copy(defaultWorkspaceId = before) }
                report(e)
            }
        }
    }

    /** Who sees a standalone task (the task detail's "Who sees it"). */
    override fun setTaskAudience(taskId: String, audience: com.notivelo.core.TaskAudience, teamId: String?) {
        val before = _state.value.taskInfo[taskId]
        _state.update { it.copy(taskInfo = it.taskInfo + (taskId to TaskInfo(before?.workspaceName.orEmpty(), audience))) }
        viewModelScope.launch {
            try {
                val d = blocking { backend.setTaskAudience(taskId, audience, teamId) }
                _state.update { it.copy(details = it.details + (taskId to d)) }
            } catch (e: BackendError) {
                _state.update { s -> s.copy(taskInfo = if (before != null) s.taskInfo + (taskId to before) else s.taskInfo - taskId) }
                report(e)
            }
        }
    }

    override fun addQuickTask(text: String) {
        val s = _state.value
        val pageId = s.quickAdd?.pageId?.takeIf { s.workspaceOfPage(it) != null }
        val ws = pageId?.let { s.workspaceOfPage(it) } ?: s.newTaskWorkspaceId ?: return
        val me = s.user?.id ?: return
        if (text.isBlank()) return
        val due = s.quickAdd?.dueDate
        viewModelScope.launch {
            try {
                val made = blocking { backend.quickAdd(ws, text.trim(), today().toString(), me, due, pageId) }
                _state.update { it.copy(quickAdd = null) }
                setTasks { list -> list + made }
                refreshTasks()
                loadTaskExtras(ws)
            } catch (e: BackendError) {
                _state.update { it.copy(quickAdd = null, notice = "Could not add the task.") }
            }
        }
    }

    private fun setTasks(f: (List<com.notivelo.core.Task>) -> List<com.notivelo.core.Task>) {
        _state.update { val t = f(it.tasks); it.copy(tasks = t, taskCounts = openTaskCounts(t), details = it.details.ticked(it.tasks, t, it.user?.id)) }
    }

    // Members screen

    override fun openMembers() {
        val ws = _state.value.workspaceId ?: return
        _state.update { it.copy(membersScreen = MembersState(), settings = null, taskDetailId = null) }
        viewModelScope.launch {
            try {
                val people = blocking { backend.people(ws) }
                updateMembers(ws) { it.copy(people = people) }
            } catch (e: Exception) {
                membersFailed(ws, e, "Could not load the members.")
            }
        }
        loadMemberPolicy(ws, onScreen = true)
        // The Teams and notebooks an invite can carry; quiet when it fails (no pickers).
        viewModelScope.launch {
            try {
                val extras = blocking { backend.inviteExtras(ws) }
                updateMembers(ws) { it.copy(extras = extras) }
            } catch (e: Exception) {
                // Quiet: the invite form shows no pickers.
            }
        }
    }

    override fun loadMemberPolicy(workspaceId: String) = loadMemberPolicy(workspaceId, onScreen = false)

    /** Read the core's membership policy; a failure keeps the last one (or the plain rules), except that the Members screen ([onScreen]) offers signing in again. */
    private fun loadMemberPolicy(ws: String, onScreen: Boolean) {
        viewModelScope.launch {
            try {
                val policy = blocking { backend.membershipPolicy(ws) } ?: return@launch
                _state.update { it.copy(memberPolicies = it.memberPolicies + (ws to policy)) }
            } catch (e: BackendError.Other) {
                if (onScreen && e.code == REAUTH_CODE) membersFailed(ws, e, "")
            } catch (e: Exception) {
                // Quiet: the screens fall back to the role rules.
            }
        }
    }

    override fun closeMembers() {
        _state.update { it.copy(membersScreen = null) }
    }

    override fun inviteMember(email: String, role: String) = inviteMemberWith(email, role, emptyList(), emptyList())

    override fun inviteMemberWith(email: String, role: String, teamIds: List<String>, notebooks: List<InviteGive>) = peopleCall("Could not send the invite.") { ws ->
        val to = email.trim().lowercase()
        val give = notebooks.map {
            com.notivelo.core.InviteNotebook(it.id, when (it.role) {
                "view" -> com.notivelo.core.GrantRole.VIEW
                "manage" -> com.notivelo.core.GrantRole.MANAGE
                else -> com.notivelo.core.GrantRole.EDIT
            })
        }
        val r = blocking { if (teamIds.isEmpty() && give.isEmpty()) backend.inviteMember(ws, to, role) else backend.inviteMemberWith(ws, to, role, teamIds, give) }
        val people = blocking { backend.people(ws) }
        updateMembers(ws) { it.copy(people = people, busy = false, links = it.links.withLink(to, r.inviteUrl), linkFor = if (r.inviteUrl != null) to else null, sent = it.sent + 1) }
        _state.update { it.copy(notice = MemberRules.invitedToast(r, to)) }
    }

    override fun resendInvite(email: String) = peopleCall("Could not send the invite.") { ws ->
        val r = blocking { backend.resendInvite(ws, email) }
        val people = blocking { backend.people(ws) }
        updateMembers(ws) { it.copy(people = people, busy = false, links = it.links.withLink(email, r.inviteUrl), linkFor = if (r.inviteUrl != null) email else it.linkFor) }
        _state.update { it.copy(notice = MemberRules.resentToast(r, email)) }
    }

    override fun setMemberRole(userId: String, role: String) = peopleCall("Could not change the role.") { ws ->
        blocking { backend.setMemberRole(ws, userId, role) }
        val people = blocking { backend.people(ws) }
        updateMembers(ws) { it.copy(people = people, busy = false) }
    }

    override fun removeMember(userId: String) = peopleCall("Could not remove the member.") { ws ->
        blocking { backend.removeMember(ws, userId) }
        val people = blocking { backend.people(ws) }
        updateMembers(ws) { it.copy(people = people, busy = false) }
        _state.update { it.copy(notice = "Member removed") }
    }

    override fun revokeInvite(email: String) = peopleCall("Could not cancel the invite.") { ws ->
        blocking { backend.revokeInvite(ws, email) }
        val people = blocking { backend.people(ws) }
        updateMembers(ws) { it.copy(people = people, busy = false, links = it.links - email, linkFor = it.linkFor?.takeIf { f -> f != email }) }
    }

    private fun Map<String, String>.withLink(email: String, url: String?) = if (url == null) this - email else this + (email to url)

    /** Run one Members write: marks the screen busy, the [call] ends it with the new people; failures show on the screen. */
    private fun peopleCall(failure: String, call: suspend (workspaceId: String) -> Unit) {
        val s = _state.value
        val ws = s.workspaceId ?: return
        val screen = s.membersScreen
        if (screen == null || screen.busy) return
        updateMembers(ws) { it.copy(busy = true, error = null, reauth = false) }
        viewModelScope.launch {
            try {
                call(ws)
            } catch (e: Exception) {
                membersFailed(ws, e, failure)
            }
        }
    }

    private fun updateMembers(ws: String, f: (MembersState) -> MembersState) {
        _state.update { s -> val m = s.membersScreen; if (m != null && s.workspaceId == ws) s.copy(membersScreen = f(m)) else s }
    }

    private fun membersFailed(ws: String, e: Exception, failure: String) {
        if (e is BackendError.SignedOut) return expire()
        val message = when (e) {
            is BackendError.Offline -> "You're offline."
            is BackendError.Other -> e.message?.takeIf { it.isNotBlank() } ?: failure
            else -> failure
        }
        updateMembers(ws) { it.copy(busy = false, error = message, reauth = (e as? BackendError.Other)?.code == REAUTH_CODE) }
    }
    // Local-first sync (M7, docs/rewrite/status/notes/m7-uniffi.md): the core keeps the tree, tasks and page edits on the device and
    // sends what is queued; the app syncs on launch, workspace switch, foreground, network back, after unlocking, and on a timer.
    private fun listenForSync() {
        try {
            backend.setSyncListener(
                onRemapped = { ids -> viewModelScope.launch { applyRemap(ids) } },
                onOffline = { off -> viewModelScope.launch { _state.update { if (it.syncOffline == off) it else it.copy(syncOffline = off) } } },
            )
        } catch (e: Exception) {
            // No core yet: the next sign-in registers it.
        }
    }

    private fun startSyncLoop() {
        if (syncLoop?.isActive == true) return
        syncLoop = viewModelScope.launch {
            var waited = 0L
            while (isActive) {
                delay(OfflineSync.PENDING_MS)
                waited += OfflineSync.PENDING_MS
                if (!foreground) continue
                if (waited >= OfflineSync.EVERY_MS) {
                    waited = 0L
                    syncNow(timer = true)
                } else if (_state.value.syncOffline || _state.value.waiting > 0) {
                    // Task writes queue too: keep the "waiting" count current between syncs.
                    refreshPending()
                }
            }
        }
    }

    /** The app came to the front (MainActivity's onStart): sync now. */
    fun onForeground() {
        foreground = true
        syncNow()
        account.catchUpMentions()
    }

    fun onBackground() {
        foreground = false
        if (_state.value.phase == Phase.SignedIn) account.appLeft()
    }

    /** The device's network came back (MainActivity's network callback): an offline start tries the server, a session syncs. */
    fun onNetworkBack() {
        if (_state.value.offlineStart) retryConnection() else syncNow()
    }

    /**
     * Sync the open workspace (send what is queued, pull the change feed) unless one is running. The timer leaves alone a session
     * that is offline with a page made offline open (syncing would close its editor every time); the other triggers don't.
     */
    fun syncNow(full: Boolean = false, timer: Boolean = false) {
        val s = _state.value
        if (s.workspaces.isEmpty()) return
        if (s.phase != Phase.SignedIn || syncing) return
        if (timer && s.syncOffline && localOpen != null && localOpen == s.pageId) return
        syncing = true
        viewModelScope.launch {
            try {
                sync(full)
            } finally {
                syncing = false
            }
        }
    }

    /** Sync every workspace at once (`sync_all`): send what is queued, pull, then draw from the store. */
    private suspend fun sync(full: Boolean) {
        // The server refuses a live connection to an id it does not know (and the core then drops the page's copy): close first.
        val local = localOpen?.takeIf { it == _state.value.pageId && handle != null }
        if (local != null) closeHandle()
        val known = _state.value.workspaces
        val r = try {
            blocking { backend.syncAll(full, known) ?: UnifiedFallback.syncAll(backend, full, known) }
        } catch (e: BackendError.SignedOut) {
            expire()
            return
        } catch (e: BackendError) {
            null
        }
        if (r != null) applySync(r)
        if (r != null && !r.result.offline) askTaskPeople()
        takeRemovedWorkspaces()
        val pending = try { blocking { backend.pendingChanges() } } catch (e: Exception) { r?.result?.waiting ?: 0 }
        _state.update { it.copy(syncOffline = r?.result?.offline ?: it.syncOffline, waiting = pending) }
        // Still offline (the id did not change): edit it again.
        if (local != null && _state.value.pageId == local && handle == null) openPageHandle(local)
    }

    private suspend fun applySync(a: AccountSync) {
        val r = a.result
        if (r.remapped.isNotEmpty()) _state.update { OfflineSync.remap(it, r.remapped) }
        if (a.forgotten.isNotEmpty()) {
            // The core's notices name the workspaces (and say what was discarded); the general sentence only when it has none.
            if (!takeRemovedWorkspaces()) _state.update { it.copy(notice = if (a.forgotten.size == 1) "A workspace is no longer available." else "Some workspaces are no longer available.") }
            reloadWorkspaces(null)
            return
        }
        val s = _state.value
        OfflineSync.closeNotice(s.pageId, r, s.extras.unlocked)?.let { msg -> _state.update { it.copy(pageId = null, notice = msg) } }
        if (r.treeChanged || r.remapped.isNotEmpty()) storedAccount(_state.value.workspaces)?.let { applyAccount(it) }
        if (r.tasksChanged) {
            storedTasks(_state.value.workspaces)?.let { applyTaskRows(it) }
            if (!r.offline) _state.value.workspaceId?.let { loadLookups(it) }
        }
        OfflineSync.refusedNotice(r.refused)?.let { msg -> _state.update { it.copy(notice = msg) } }
        val flush = OfflineSync.pagesToFlush(r, _state.value.pageId)
        if (flush.isNotEmpty()) {
            viewModelScope.launch {
                for (p in flush) try { blocking { backend.flushPageEdits(p) } } catch (e: Exception) { }
            }
        }
    }

    /** Ids made offline switched to the server's (the core's listener): follow them, and draw the stored tree that has them. */
    private suspend fun applyRemap(ids: Map<String, String>) {
        if (ids.isEmpty()) return
        if (localOpen != null && ids.containsKey(localOpen)) localOpen = null
        _state.update { OfflineSync.remap(it, ids) }
        storedAccount(_state.value.workspaces)?.let { applyAccount(it) }
    }

    /** After a tree or task write: what waits to be sent, and whether the core found the server unreachable. */
    fun refreshPending() {
        viewModelScope.launch {
            val (n, off) = try { blocking { backend.pendingChanges() to backend.isOffline() } } catch (e: Exception) { return@launch }
            _state.update { if (it.waiting == n && it.syncOffline == off) it else it.copy(waiting = n, syncOffline = off) }
        }
    }

    /** Ends the open page's live connection but keeps it on screen (what is stored is shown until it opens again). */
    private suspend fun closeHandle() {
        val old = handle ?: return
        handle = null
        taskSteps.forgetPages()
        watchJob?.cancel()
        _state.value.page?.editing?.let { e -> blocking { try { e.engine.close() } catch (x: Exception) { } } }
        _state.update { s -> s.page?.let { s.copy(page = it.copy(editing = null)) } ?: s }
        blocking { try { old.close() } catch (e: Exception) { } }
    }

    // The open page

    private suspend fun openPageHandle(id: String?) {
        val old = handle
        handle = null
        // The page's own history goes with its handle; so do the task changes kept beside it.
        taskSteps.forgetPages()
        _state.value.page?.editing?.let { e ->
            val empty = old != null && isEmpty(e)
            blocking { try { e.engine.close() } catch (x: Exception) { } }
            if (empty) blocking { try { old?.deleteEmptyBox(e.boxId) } catch (x: Exception) { } }
        }
        if (old != null) blocking { try { old.close() } catch (e: Exception) { } }
        if (id == null) {
            _state.update { it.copy(page = null) }
            return
        }
        taskModel.check()
        if (_state.value.taskModel.pickPage != id) taskModel.clearPicks()
        val cached = blocking { backend.cachedPage(id) }
        _state.update { it.copy(page = PageView(id, cached)) }
        val locked = _state.value.tree?.pages?.firstOrNull { it.id == id }?.locked == true
        if (locked && !_state.value.extras.unlocked) return
        // A page made offline: edit it live only while offline (its edits wait on the device). Online, send it first: the sync gives it
        // the server's id and it opens under that one (the server refuses a connection to an id it does not know).
        if (blocking { backend.isLocalNode(id) }) {
            if (!blocking { backend.isOffline() }) {
                editPage(id) { it.copy(status = PageStatus.Connecting) }
                syncNow()
                return
            }
            localOpen = id
        } else if (localOpen == id) {
            localOpen = null
        }
        val events = object : PageEvents {
            override fun onStatus(status: PageStatus) {
                viewModelScope.launch { editPage(id) { it.copy(status = status) } }
            }

            override fun onChange(info: PageInfo) {
                viewModelScope.launch { applyPage(id, info) }
            }
        }
        try {
            val h = blocking { backend.openPage(id, events) }
            if (_state.value.pageId == id) {
                handle = h
                startPageWatch(id, h)
            } else {
                blocking { h.close() }
            }
        } catch (e: BackendError.SignedOut) {
            expire()
        } catch (e: BackendError) {
            editPage(id) { it.copy(status = PageStatus.Offline) }
        }
    }

    private var watchJob: kotlinx.coroutines.Job? = null
    private var lastSpot: String? = null

    override fun follow(person: PagePerson) {
        val pid = _state.value.pageId ?: return
        lastSpot = null
        editPage(pid) { it.copy(following = Follow.toggle(it.following, person), reveal = null) }
    }

    override fun stopFollowing() {
        val pid = _state.value.pageId ?: return
        lastSpot = null
        editPage(pid) { if (it.following == null) it else it.copy(following = null) }
    }

    /**
     * While the page is open: show this person to the others once the page is connected, then read how many edits are unsent (the
     * bar's Saved / Saving), who else is here and where their carets are, until the page or its handle changes. The core's page lock
     * is held while a call runs, so these go through [blocking].
     */
    private fun startPageWatch(id: String, h: PageHandle) {
        watchJob?.cancel()
        watchJob = viewModelScope.launch {
            var announced = false
            while (isActive && _state.value.pageId == id && handle === h) {
                val view = _state.value.page
                if (view?.status == PageStatus.Synced && !announced) {
                    val canEdit = _state.value.canEditPage(id)
                    blocking { try { h.announcePresence(canEdit) } catch (e: Exception) { } }
                    announced = true
                } else if (view?.status != PageStatus.Synced) {
                    announced = false
                }
                val me = _state.value.user?.id
                val read = blocking {
                    try { Triple(h.unsentUpdates(), h.presence(), h.remoteCursors()) } catch (e: Exception) { Triple(0, emptyList<String>(), emptyList()) }
                }
                val people = Presence.people(read.second, me)
                val carets = read.third
                editPage(id) { v ->
                    val following = Follow.stillHere(v.following, people)
                    val spot = Follow.caretOf(following, carets)
                    val reveal = if (spot != null && Follow.spot(spot) != lastSpot) {
                        lastSpot = Follow.spot(spot)
                        Reveal(spot.boxId, spot.head.toInt(), (v.reveal?.n ?: 0) + 1)
                    } else {
                        v.reveal
                    }
                    if (following == null) lastSpot = null
                    if (v.unsent == read.first && v.people == people && v.carets == carets && v.following == following && v.reveal == reveal) v
                    else v.copy(unsent = read.first, people = people, carets = carets, following = following, reveal = reveal)
                }
                showCarets(carets)
                delay(Presence.pollMillis(people.size, read.first))
            }
        }
    }

    /** The edited box draws the others' carets in it (its own session holds them). */
    private fun showCarets(carets: List<com.notivelo.core.BoxCursor>) {
        val e = _state.value.page?.editing ?: return
        val mine = carets.filter { it.boxId == e.boxId }.map { com.notivelo.core.RemoteCursor(it.userId, it.anchor, it.head) }
        try { e.engine.setRemoteCursors(mine) } catch (x: Exception) { }
    }

    override fun cursorMoved(boxId: String, anchor: Int, head: Int) {
        val h = handle ?: return
        viewModelScope.launch { blocking { try { h.setLocalCursor(boxId, anchor, head) } catch (e: Exception) { } } }
    }

    // Editing a box: a core session on it (others' edits come into it, its edits go into the page)

    /** You can only view the page (the open one): its workspace, its notebook or its share gives no editing; says so once per tap. */
    private fun viewOnly(pageId: String? = _state.value.pageId): Boolean {
        val words = _state.value.viewOnlyNotice(pageId) ?: return false
        _state.update { it.copy(notice = words) }
        return true
    }

    override fun startEditing(boxId: String, tapX: Float, tapY: Float) {
        if (viewOnly()) return
        // A finger tap on text with the pen bar open (finger drawing off) is a wish to type: the bar closes.
        closeInkBar()
        viewModelScope.launch { openEditing(boxId, tapX, tapY) }
    }

    private suspend fun openEditing(boxId: String, tapX: Float, tapY: Float) {
        val s = _state.value
        val pid = s.pageId ?: return
        val h = handle ?: return
        val ws = s.workspaceId ?: return
        if (s.page?.editing?.boxId == boxId) return
        try {
            val engine = blocking { h.openEditor(boxId, ws) }
            if (_state.value.pageId != pid || handle !== h) {
                blocking { engine.close() }
                return
            }
            val old = _state.value.page?.editing
            editPage(pid) { it.copy(editing = EditingBox(boxId, engine, tapX, tapY)) }
            if (old != null) {
                val empty = isEmpty(old)
                blocking { old.engine.close() }
                if (empty) {
                    blocking { try { h.deleteEmptyBox(old.boxId) } catch (x: Exception) { } }
                    reloadPage(pid)
                }
            }
            refreshFlags(pid)
            loadMembers(ws)
        } catch (e: Exception) {
            _state.update { it.copy(notice = "This box could not be opened for editing.") }
        }
    }

    /** The box being edited holds nothing (and is not the page's document): it goes when editing ends, as the web drops an empty box you leave. */
    private suspend fun isEmpty(e: EditingBox): Boolean {
        if (e.boxId == "default") return false
        return blocking { try { e.engine.render().view.text.isBlank() } catch (x: Exception) { false } }
    }

    override fun stopEditing() {
        stopFollowing()
        val pid = _state.value.pageId ?: return
        val e = _state.value.page?.editing ?: return
        val h = handle
        editPage(pid) { it.copy(editing = null) }
        if (h != null) viewModelScope.launch { blocking { try { h.clearLocalCursor() } catch (x: Exception) { } } }
        viewModelScope.launch {
            val empty = h != null && isEmpty(e)
            blocking { try { e.engine.close() } catch (x: Exception) { } }
            if (empty && h != null) blocking { try { h.deleteEmptyBox(e.boxId) } catch (x: Exception) { } }
            if (empty) reloadPage(pid) else refreshFlags(pid)
        }
    }

    // Boxes: create, move, resize (one core call each, so one undo step each)

    private fun closeInkBar() {
        if (_state.value.ink.open) _state.update { it.copy(ink = it.ink.copy(open = false), page = it.page?.copy(inkPick = InkPick.None)) }
    }

    override fun createBox(x: Double, y: Double) {
        if (viewOnly()) return
        closeInkBar()
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        val top = _state.value.page?.info?.boxes?.maxOfOrNull { it.z } ?: 0.0
        viewModelScope.launch {
            val old = _state.value.page?.editing
            if (old != null) {
                editPage(pid) { it.copy(editing = null) }
                val empty = isEmpty(old)
                blocking { try { old.engine.close() } catch (x: Exception) { } }
                if (empty) blocking { try { h.deleteEmptyBox(old.boxId) } catch (x: Exception) { } }
            }
            try {
                val id = blocking { h.createBox(x, y, NEW_BOX_WIDTH, top + 1.0) }
                reloadPage(pid)
                openEditing(id, -1f, -1f)
            } catch (e: BackendError) {
                reloadPage(pid)
                _state.update { it.copy(notice = "Could not add a text box.") }
            }
        }
    }

    override fun moveBox(id: String, x: Double, y: Double) = boxWrite("Could not move the box.") { h ->
        h.moveBox(id, x, y)
    }

    override fun resizeBox(id: String, width: Double) = boxWrite("Could not resize the box.") { h ->
        h.resizeBox(id, width)
    }

    // Page title and icon (the page header): shown at once in the tree, then the server, then the tree as the server has it

    override fun renamePage(id: String, title: String) = pageMetaWrite(id, "Could not rename the page.", { it.copy(title = title) }) {
        backend.renamePage(id, title)
    }

    override fun setPageIcon(id: String, icon: String?) = pageMetaWrite(id, "Could not change the icon.", { it.copy(icon = icon) }) {
        backend.setPageIcon(id, icon)
    }

    private fun pageMetaWrite(id: String, failure: String, change: (com.notivelo.core.PageMeta) -> com.notivelo.core.PageMeta, call: () -> Unit) {
        if (viewOnly(id)) return
        val ws = _state.value.workspaceId ?: return
        _state.update { s ->
            val tree = s.tree ?: return@update s
            s.copy(tree = tree.copy(pages = tree.pages.map { if (it.id == id) change(it) else it }))
        }
        viewModelScope.launch {
            try {
                blocking { call() }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = failure) }
            }
            try {
                val tree = blocking { backend.treeAfterWrite(ws) }
                applyTree(ws, tree, loading = false)
                refreshPending()
            } catch (e: BackendError) {
            }
        }
    }

    override fun reloadTasks() = refreshTasks()

    override fun comments(op: com.notivelo.app.ui.page.CommentOp) {
        if (op is com.notivelo.app.ui.page.CommentOp.Unmark) {
            unmarkComment(op.threadId)
            return
        }
        viewModelScope.launch {
            try {
                val r = blocking { com.notivelo.app.ui.page.PageComments.run(backend, op) }
                com.notivelo.app.ui.page.PageComments.apply(r)
                if (r is com.notivelo.app.ui.page.CommentResult.Removed) unmarkComment(r.threadId)
            } catch (e: BackendError) {
                // A list that can't load (offline) stays empty without a notice; the badge shows nothing.
                if (op !is com.notivelo.app.ui.page.CommentOp.Load) {
                    _state.update { it.copy(notice = com.notivelo.app.ui.page.PageComments.failure(op)) }
                }
            }
        }
    }

    override fun versions(op: com.notivelo.app.ui.page.VersionOp) {
        if (op is com.notivelo.app.ui.page.VersionOp.Restore && viewOnly()) {
            com.notivelo.app.ui.page.PageVersions.failed(op)
            return
        }
        val h = handle
        viewModelScope.launch {
            try {
                val r = blocking { com.notivelo.app.ui.page.PageVersions.run(backend, h, op) }
                com.notivelo.app.ui.page.PageVersions.apply(op, r, this@AppViewModel)
                if (op is com.notivelo.app.ui.page.VersionOp.Restore) {
                    _state.update { it.copy(notice = "Restored the version.") }
                    _state.value.pageId?.let { reloadPage(it) }
                }
            } catch (e: BackendError) {
                com.notivelo.app.ui.page.PageVersions.failed(op)
                val msg = when (op) {
                    is com.notivelo.app.ui.page.VersionOp.Load -> "Could not load the versions."
                    is com.notivelo.app.ui.page.VersionOp.Preview -> "Could not load this version."
                    is com.notivelo.app.ui.page.VersionOp.Restore -> "Could not restore the version."
                }
                _state.update { it.copy(notice = msg) }
            }
        }
    }

    override fun exportMarkdown() {
        val s = _state.value
        val h = handle ?: return
        val title = s.tree?.pages?.firstOrNull { it.id == s.pageId }?.title?.ifEmpty { "Untitled" } ?: "Untitled"
        val tasks = com.notivelo.app.ui.page.PageExport.taskLines(s.tasks)
        viewModelScope.launch {
            try {
                val md = blocking { com.notivelo.app.ui.page.PageExport.markdown(h.document(), title, tasks) }
                com.notivelo.app.ui.page.PageExport.ready = title to md
            } catch (e: Exception) {
                _state.update { it.copy(notice = "Could not export the page.") }
            }
        }
    }

    override fun exportPdf() {
        val s = _state.value
        val h = handle ?: return
        val title = s.tree?.pages?.firstOrNull { it.id == s.pageId }?.title?.ifEmpty { "Untitled" } ?: "Untitled"
        val tasks = com.notivelo.app.ui.page.PageExport.taskLines(s.tasks)
        viewModelScope.launch {
            try {
                val md = blocking { com.notivelo.app.ui.page.PageExport.markdown(h.document(), title, tasks) }
                com.notivelo.app.ui.page.PageExport.readyPdf = title to md
            } catch (e: Exception) {
                _state.update { it.copy(notice = "Could not export the page.") }
            }
        }
    }

    override fun moveBlockToBox(targetBoxId: String, from: Int, locate: (TextEngine) -> Pair<Int, Boolean>?) {
        if (viewOnly()) return
        val s = _state.value
        val pid = s.pageId ?: return
        val h = handle ?: return
        val ws = s.workspaceId ?: return
        val src = s.page?.editing ?: return
        if (src.boxId == targetBoxId) return
        viewModelScope.launch {
            try {
                val tgt = blocking { h.openEditor(targetBoxId, ws) }
                val spot = locate(tgt)
                // Take from the edited box, put in the target, one page undo step; a refused insert puts the take back.
                val moved = spot != null && blocking {
                    val e = src.engine
                    val slice = (if (e.pickCount() > 0) e.takePicks() else e.takeBlock(from)) ?: return@blocking false
                    if (tgt.insertBlockAt(spot.first, slice, spot.second)) {
                        h.linkUndoSteps(listOf(e, tgt))
                        true
                    } else {
                        e.undo()
                        false
                    }
                }
                if (!moved || _state.value.pageId != pid || handle !== h) {
                    blocking { tgt.close() }
                    return@launch
                }
                // The target box is edited next, with the caret in the moved block (as the Apple app).
                editPage(pid) { it.copy(editing = EditingBox(targetBoxId, tgt)) }
                blocking { try { src.engine.close() } catch (x: Exception) { } }
                refreshFlags(pid)
            } catch (e: Exception) {
                _state.update { it.copy(notice = "Could not move the block.") }
            }
        }
    }

    // Images phase B (docs/design/images.md): a picture moved between boxes' text and the canvas, one `moveImage` (one undo step).

    override fun moveImage(fromBox: String, index: Int, to: ImageTarget) {
        if (viewOnly() || index < 0) return
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        viewModelScope.launch { runMoveImage(pid, h, fromBox, index, to) }
    }

    override fun moveImageToBox(fromBox: String, index: Int, targetBoxId: String, locate: (TextEngine) -> Int?) {
        if (viewOnly() || index < 0 || fromBox == targetBoxId) return
        val s = _state.value
        val pid = s.pageId ?: return
        val h = handle ?: return
        val ws = s.workspaceId ?: return
        viewModelScope.launch {
            // The drop's block index in the target's text: from the engine already open on it, or one opened for the question.
            val edited = _state.value.page?.editing?.takeIf { it.boxId == targetBoxId }
            val at: Int? = try {
                if (edited != null) {
                    locate(edited.engine)
                } else {
                    val tgt = blocking { h.openEditor(targetBoxId, ws) }
                    try {
                        locate(tgt)
                    } finally {
                        blocking { try { tgt.close() } catch (x: Exception) { } }
                    }
                }
            } catch (e: Exception) {
                null
            }
            if (_state.value.pageId != pid || handle !== h) return@launch
            if (at == null) {
                // Nowhere to put it: the page as it is (a dragged picture box's preview goes back).
                reloadPage(pid)
                return@launch
            }
            runMoveImage(pid, h, fromBox, index, ImageTarget.InBox(targetBoxId, at.toUInt()))
        }
    }

    /**
     * The move itself. The core writes the boxes' text directly, so a session open on the source or the target would show what it
     * had: the edited box stops being edited first (its view goes), then the page is read again (rev: the canvas drops its drag
     * preview and the drawn boxes show the move). Undo is the page's: the move is one step.
     */
    private suspend fun runMoveImage(pid: String, h: PageHandle, fromBox: String, index: Int, to: ImageTarget) {
        val e = _state.value.page?.editing
        val target = (to as? ImageTarget.InBox)?.boxId
        if (e != null && (e.boxId == fromBox || e.boxId == target)) {
            editPage(pid) { it.copy(editing = null) }
            blocking { try { e.engine.close() } catch (x: Exception) { } }
        }
        try {
            blocking { h.moveImage(fromBox, index, to) }
        } catch (x: Exception) {
            _state.update { it.copy(notice = "Could not move the picture.") }
        }
        reloadPage(pid)
    }

    override fun createLinkedPage(title: String, done: (String) -> Unit) {
        val s = _state.value
        val pid = s.pageId ?: return
        val section = s.tree?.pages?.firstOrNull { it.id == pid }?.sectionId ?: return
        val ws = s.workspaceId ?: return
        viewModelScope.launch {
            try {
                val id = blocking { backend.createLinkedPage(section, title) }
                done(id)
                // The new page shows in the tree (and the `[[` menu) after the tree is read again.
                try {
                    refreshPending()
                    applyTree(ws, blocking { backend.treeAfterWrite(ws) }, loading = false)
                } catch (e: BackendError) {
                }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not create the page.") }
            }
        }
    }

    /** Take a thread's anchor off every box of the open page (the edited box through its view, the others through a session each). */
    private fun unmarkComment(threadId: String) {
        val page = _state.value.page ?: return
        val h = handle ?: return
        val ws = _state.value.workspaceId ?: return
        val args = "{\"threadId\":\"${threadId.replace("\"", "")}\"}"
        val editing = page.editing
        if (editing != null && !com.notivelo.app.edit.EditorFocus.run("unsetComment", args)) editing.engine.command("unsetComment", args)
        val info = page.info ?: return
        val others = com.notivelo.app.ui.page.PageLayout.withDefault(info.boxes, info.content).map { it.id }.filter { it != editing?.boxId }.distinct()
        if (others.isEmpty()) return
        viewModelScope.launch {
            blocking {
                for (id in others) {
                    try {
                        val e = h.openEditor(id, ws)
                        try {
                            e.command("unsetComment", args)
                        } finally {
                            e.close()
                        }
                    } catch (e: Exception) {
                        // A box that can't be opened keeps the anchor; the web leaves orphan anchors unstyled.
                    }
                }
            }
        }
    }

    override fun loadBacklinks(pageId: String) {
        viewModelScope.launch {
            try {
                val links = blocking { backend.backlinks(pageId) }
                PageBacklinks.put(pageId, links)
            } catch (e: BackendError) {
            }
        }
    }

    override fun setPageSettings(color: String?, rules: String?) = boxWrite("Could not change the page.") { h -> h.setPageSettings(color, rules) }

    // Templates on an empty page (ui/page/Templates.kt): the content goes in with one LivePage call (one undo step)

    override fun loadTemplates() {
        val ws = _state.value.workspaceId ?: return
        viewModelScope.launch {
            try {
                val list = blocking { backend.templates(ws) }
                SavedTemplates.put(ws, list)
            } catch (e: BackendError) {
            }
        }
    }

    override fun useBuiltinTemplate(id: String) {
        val t = PageTemplates.builtin(id) ?: return
        startFromTemplate(t.name) {
            val (long, short, _) = PageTemplates.now()
            TemplateFill(t.contentJson(long), "canvas", t.title(long, short), t.icon)
        }
    }

    override fun useTemplate(templateId: String) {
        val pid = _state.value.pageId ?: return
        val info = SavedTemplates.list.firstOrNull { it.id == templateId }
        startFromTemplate(info?.name ?: "template") {
            val c = backend.useTemplate(templateId, pid)
            val (long, _, time) = PageTemplates.now()
            TemplateFill(c.contentJson, c.kind, PageTemplates.filled(c.title, long, time), c.icon ?: info?.icon)
        }
    }

    private class TemplateFill(val json: String, val kind: String, val title: String, val icon: String?)

    private fun startFromTemplate(name: String, content: () -> TemplateFill) {
        if (viewOnly()) return
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        if (templateBusy) return
        templateBusy = true
        viewModelScope.launch {
            try {
                val fill = blocking { content() }
                val (long, _, time) = PageTemplates.now()
                blocking { h.insertTemplateContent(fill.json, fill.kind, long, time) }
                reloadPage(pid)
                // The template's tasks were made on the server for this page: read the tasks again so their lines show as tasks.
                refreshTasks()
                // Title and icon from the template, only when the page has none.
                val meta = _state.value.tree?.pages?.firstOrNull { it.id == pid }
                if (meta != null && meta.title.isEmpty() && fill.title.isNotEmpty()) renamePage(pid, fill.title)
                if (meta != null && meta.icon.isNullOrEmpty() && !fill.icon.isNullOrEmpty()) setPageIcon(pid, fill.icon)
                _state.update { it.copy(notice = "Started from $name") }
            } catch (e: Exception) {
                _state.update { it.copy(notice = (e as? BackendError)?.message ?: "Could not use the template.") }
            } finally {
                templateBusy = false
            }
        }
    }

    private var templateBusy = false

    // Whole boxes: copy, cut, paste, duplicate, delete (edit/BoxClipboard.kt holds the clip; one core call per box change)

    override fun copyBoxes(ids: List<String>, cut: Boolean) {
        if (ids.isEmpty()) return
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        viewModelScope.launch {
            try {
                if (cut && viewOnly()) return@launch
                val json = blocking { h.boxesJson(ids) }
                if (cut) blocking { ids.forEach { h.deleteBoxWithContent(it) } }
                // a cut's first paste moves its tasks; later pastes copy them (the web's clip.cut)
                BoxClipboard.put(if (cut) BoxClipboard.withCut(json, true) else json)
            } catch (e: Exception) {
                _state.update { it.copy(notice = if (cut) "Could not cut the boxes." else "Could not copy the boxes.") }
            }
            if (cut) reloadPage(pid)
        }
    }

    /** Copies of a clip's tasks for the open page (old id to new id; Mac audit #3: copies shared the original tasks). */
    private fun cloneClipTasks(json: String): Map<String, String> {
        val pid = _state.value.pageId ?: return emptyMap()
        val ids = BoxClipboard.taskIdsOf(json)
        if (ids.isEmpty()) return emptyMap()
        return try { backend.cloneTasksForPage(pid, ids) } catch (e: Exception) { emptyMap() }
    }

    override fun pasteBoxes(x: Double?, y: Double?) {
        val json = BoxClipboard.current() ?: return
        val cut = BoxClipboard.isCut(json)
        boxWrite("Could not paste the boxes.") { h ->
            h.pasteBoxes(json, x, y, if (cut) emptyMap() else cloneClipTasks(json))
            if (cut) BoxClipboard.put(BoxClipboard.withCut(json, false))
        }
    }

    override fun duplicateBoxes(ids: List<String>) {
        if (ids.isEmpty()) return
        boxWrite("Could not duplicate the boxes.") { h ->
            val json = h.boxesJson(ids)
            h.pasteBoxes(json, null, null, cloneClipTasks(json))
        }
    }

    /** The boxes go, and their tasks to the Trash with them (the web's deleteTasksRemovedFromPage; Mac audit #4). */
    override fun deleteBoxes(ids: List<String>) {
        if (ids.isEmpty()) return
        var taskIds: List<String> = emptyList()
        boxWrite("Could not delete the boxes.") { h ->
            taskIds = try { BoxClipboard.taskIdsOf(h.boxesJson(ids)) } catch (e: Exception) { emptyList() }
            ids.forEach { h.deleteBoxWithContent(it) }
            viewModelScope.launch {
                val parent = _state.value.tasks.associate { it.id to it.parentId }
                for (id in taskIds) {
                    var p = parent[id]
                    var under = false
                    while (p != null) { if (p in taskIds) { under = true; break }; p = parent[p] }
                    if (!under) deleteTask(id)
                }
                offerBoxUndo(ids.size, taskIds)
            }
        }
    }

    /**
     * The toast after a box delete, with Undo (the web's "Text box deleted"; Mac audit #84): the page's undo brings the boxes back with
     * their lines (one step per box), and their tasks come back from the Trash without placing their lines again (`restoreTasksKeepLines`).
     */
    private fun offerBoxUndo(count: Int, taskIds: List<String>) {
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        undoSteps = emptyList()
        toastStep = null
        boxUndo = {
            viewModelScope.launch {
                if (_state.value.pageId == pid && handle === h) {
                    blocking { repeat(count) { try { h.undo() } catch (e: Exception) { } } }
                    reloadPage(pid)
                }
                if (taskIds.isNotEmpty()) {
                    try { blocking { backend.restoreTasksKeepLines(taskIds) } } catch (e: Exception) { }
                    refreshTasks()
                }
            }
        }
        _state.update { it.copy(undoLabel = if (count == 1) "Text box deleted" else "$count text boxes deleted") }
    }

    private fun boxWrite(failure: String, call: (PageHandle) -> Unit) {
        if (viewOnly()) return
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        viewModelScope.launch {
            try {
                blocking { call(h) }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = failure) }
            }
            reloadPage(pid)
        }
    }

    // Images and files: the picker (the edited box takes the upload), opening a stored file

    override fun pickMedia(kind: MediaKind) {
        val editing = _state.value.page?.editing
        if (editing == null) {
            _state.update { it.copy(notice = "Tap into a text box first.") }
            return
        }
        _state.update { it.copy(pickRequest = kind) }
    }

    override fun clearPickRequest() {
        _state.update { if (it.pickRequest == null) it else it.copy(pickRequest = null) }
    }

    /** Uploads a picked or pasted file to the page's workspace, then inserts an image or a file card at the caret of the box that was edited. */
    override fun uploadMedia(file: PickedFile?) {
        val s = _state.value
        val pid = s.pageId ?: return
        val ws = s.workspaceId ?: return
        if (file == null) {
            _state.update { it.copy(notice = "Could not read that file.") }
            return
        }
        // Into the box being edited now (the picker leaves the editing as it was), if it still is when the upload ends.
        val target = s.page?.editing?.boxId
        if (target == null) {
            _state.update { it.copy(notice = "Tap into a text box first.") }
            return
        }
        _state.update { it.copy(notice = "Uploading…") }
        viewModelScope.launch {
            try {
                val up = blocking { backend.uploadFile(ws, pid, file.name, file.bytes) }
                val now = _state.value
                val editing = now.page?.editing?.takeIf { it.boxId == target && now.pageId == pid }
                if (editing == null) {
                    _state.update { it.copy(notice = "Uploaded, but the text box was closed.") }
                    return@launch
                }
                val (command, args) = MediaSizing.insertCommand(up.url, up.name, up.mime, up.size)
                // The picture is in hand: the box draws it at once, without fetching it back.
                if (MediaSizing.isImage(up.mime)) media.remember(up.url, file.bytes)
                if (editing.engine.command(command, args)) {
                    _state.update { it.copy(notice = null) }
                    reloadPage(pid)
                } else {
                    _state.update { it.copy(notice = "Could not add it to the page.") }
                }
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError.Offline) {
                _state.update { it.copy(notice = "You're offline. Nothing was uploaded.") }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = e.message?.takeIf { m -> m.isNotBlank() } ?: "Could not upload the file.") }
            }
        }
    }

    /** Downloads a stored file with the session and hands it to the activity to open with the system. */
    override fun openMedia(src: String, name: String, mime: String) {
        if (src.isBlank() || src.startsWith("http://") || src.startsWith("https://")) return
        _state.update { it.copy(notice = "Opening…") }
        viewModelScope.launch {
            try {
                val f = blocking { backend.downloadFile(src) }
                val type = f.mime.ifEmpty { mime }
                val saved = blocking { media.saveForOpen(name, type, f.bytes) }
                _state.update { if (saved == null) it.copy(notice = "Could not open the file.") else it.copy(openFile = saved, notice = null) }
            } catch (e: BackendError.SignedOut) {
                expire()
            } catch (e: BackendError.Offline) {
                _state.update { it.copy(notice = "You're offline. The file can't be opened.") }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = "Could not open the file.") }
            }
        }
    }

    override fun clearOpenFile() {
        _state.update { if (it.openFile == null) it else it.copy(openFile = null) }
    }

    // Draw mode: the pen bar, and the page's ink writes (one core call per gesture, so one undo step each)

    override fun toggleDraw() {
        // Closing it always works; it opens only on a page you can edit.
        if (!_state.value.ink.open && viewOnly()) return
        stopEditing()
        _state.update { it.copy(ink = it.ink.copy(open = !it.ink.open), page = it.page?.copy(inkPick = InkPick.None)) }
    }

    override fun setInk(ink: InkSettings) {
        _state.update { s -> s.copy(ink = ink, page = if (ink.kind == com.notivelo.app.ink.InkKind.Select && ink.open) s.page else s.page?.copy(inkPick = InkPick.None)) }
    }

    override fun addInkStroke(stroke: InkStrokeSpec) = boxWrite("Could not save the stroke.") { h ->
        h.addInkStroke(stroke.tool, stroke.color, stroke.width, stroke.pressure, stroke.samples)
    }

    override fun eraseInk(track: FloatArray, partial: Boolean) = boxWrite("Could not erase.") { h ->
        h.eraseInk(track, InkSettings.ERASER_RADIUS, partial)
    }

    // Select tool: the pick lives on the page's view; edits go through the ink model and the core's one write path.

    override fun inkLasso(polygon: FloatArray) = inkPickCall("Could not select.", false) { it.inkLasso(polygon) }

    override fun inkTap(x: Float, y: Float) = inkPickCall("Could not select.", false) { it.inkTap(x, y, 8f) }

    override fun inkClearPick() {
        val pid = _state.value.pageId ?: return
        editPage(pid) { if (it.inkPick.ids.isEmpty()) it else it.copy(inkPick = InkPick.None) }
    }

    override fun inkApply(op: InkOp) {
        val ids = _state.value.page?.inkPick?.ids.orEmpty()
        if (ids.isEmpty() || viewOnly()) return
        inkPickCall("Could not change the strokes.", true) { it.inkApply(ids, op) }
    }

    private fun inkPickCall(failure: String, write: Boolean, call: (PageHandle) -> InkPick) {
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        viewModelScope.launch {
            var pick: InkPick? = null
            try {
                pick = blocking { call(h) }
            } catch (e: BackendError) {
                _state.update { it.copy(notice = failure) }
            }
            if (write) reloadPage(pid)
            if (pick != null) editPage(pid) { it.copy(inkPick = pick) }
        }
    }

    /** A pick whose strokes are no longer on the page (undone, erased, a remote edit) is dropped. */
    private fun keepPick(pv: PageView): PageView {
        if (pv.inkPick.ids.isEmpty()) return pv
        val have = pv.ink.mapTo(HashSet()) { it.id }
        return if (pv.inkPick.ids.all { it in have }) pv else pv.copy(inkPick = InkPick.None)
    }

    // Page undo: the core's one stack (text of boxes opened live, ink, boxes). While a box is edited this is still the one to call:
    // the box's session writes into the same stack, and an undone text step puts the caret back in its box.

    override fun undoPage() = pageUndo(false)

    override fun redoPage() = pageUndo(true)

    private fun pageUndo(redo: Boolean) {
        val pid = _state.value.pageId ?: return
        val h = handle ?: return
        viewModelScope.launch {
            // A batch task change made on this page is a step like any other, taken in the order the changes were made.
            val run = blocking {
                pageTaskStep(pid, h, !redo)?.let { step ->
                    step.stamp = try { h.markUndoStep(false) } catch (e: Exception) { 0L }
                    taskSteps.step(pid, redo)
                }
            }
            if (run != null) {
                if (toastStep?.undone == true) {
                    toastStep = null
                    _state.update { it.copy(undoLabel = null) }
                }
                refreshFlags(pid)
                run()
                return@launch
            }
            try {
                blocking { if (redo) h.redo() else h.undo() }
            } catch (e: BackendError) {
                // Nothing to take back.
            }
            reloadPage(pid)
        }
    }

    private var flagsPending = false

    override fun pageEdited() {
        val pid = _state.value.pageId ?: return
        if (flagsPending) return
        flagsPending = true
        viewModelScope.launch {
            try {
                refreshFlags(pid)
            } finally {
                flagsPending = false
            }
        }
    }

    private suspend fun refreshFlags(pid: String) {
        val h = handle ?: return
        val (u, r) = blocking {
            ((pageTaskStep(pid, h, true) != null) || (try { h.canUndo() } catch (e: Exception) { false })) to
                ((pageTaskStep(pid, h, false) != null) || (try { h.canRedo() } catch (e: Exception) { false }))
        }
        editPage(pid) { if (it.canUndo == u && it.canRedo == r) it else it.copy(canUndo = u, canRedo = r) }
    }

    /** Reads the page again after a local write (the core does not report those): boxes, ink, the undo flags; a box being edited that is gone (its creation undone) stops being edited. */
    private suspend fun reloadPage(pid: String) {
        val h = handle ?: return
        val seq = ++pageReadSeq
        val snap = blocking {
            val info = try { h.info() } catch (e: Exception) { null }
            val ink = if (info != null) try { h.ink() } catch (e: Exception) { null } else null
            val u = pageTaskStep(pid, h, true) != null || try { h.canUndo() } catch (e: Exception) { false }
            val r = pageTaskStep(pid, h, false) != null || try { h.canRedo() } catch (e: Exception) { false }
            val pics = if (info != null) h.pictureBoxIds().toSet() else null
            Reloaded(info, ink, u, r, pics)
        }
        // An older read finished after a newer one: its ink lacks the strokes drawn since (they would vanish until the next read).
        if (!freshRead(seq)) return
        var gone: EditingBox? = null
        editPage(pid) { pv ->
            var next = pv.copy(canUndo = snap.canUndo, canRedo = snap.canRedo, rev = pv.rev + 1)
            if (snap.info != null) next = keepPick(next.copy(info = snap.info, ink = snap.ink ?: pv.ink, pictures = snap.pictures ?: pv.pictures))
            val e = pv.editing
            if (snap.info != null && e != null && e.boxId != "default" && snap.info.boxes.none { it.id == e.boxId }) {
                gone = e
                next = next.copy(editing = null)
            }
            next
        }
        gone?.let { e -> blocking { try { e.engine.close() } catch (x: Exception) { } } }
    }

    private class Reloaded(val info: PageInfo?, val ink: List<InkShape>?, val canUndo: Boolean, val canRedo: Boolean, val pictures: Set<String>?)

    private suspend fun loadMembers(workspaceId: String) {
        if (_state.value.membersBy.containsKey(workspaceId)) return
        loadLookups(workspaceId)
    }

    private suspend fun applyPage(id: String, info: PageInfo) {
        val h = handle ?: return
        val seq = ++pageReadSeq
        val (fresh, ink) = blocking { info to h.ink() }
        val pics = blocking { h.pictureBoxIds().toSet() }
        if (freshRead(seq)) editPage(id) { keepPick(it.copy(info = fresh, ink = ink, pictures = pics)) }
        refreshFlags(id)
    }

    /**
     * Page reads (`reloadPage` after each local write, `applyPage` after a remote change) run on [io], several at once: two strokes
     * drawn quickly each start one, and the first can finish last. Each read takes a number on the main thread before it starts
     * (so it sees every write finished by then) and is shown only if no later-numbered read was shown already; otherwise the
     * stroke just drawn disappeared from the page until the next read.
     */
    private var pageReadSeq = 0L
    private var pageShownSeq = 0L

    private fun freshRead(seq: Long): Boolean {
        if (seq < pageShownSeq) return false
        pageShownSeq = seq
        return true
    }

    private fun editPage(id: String, f: (PageView) -> PageView) {
        _state.update { s -> val pv = s.page; if (pv != null && pv.pageId == id) s.copy(page = f(pv)) else s }
    }

    companion object {
        /** A box made by tapping the canvas (the web's `BOX_DEFAULT_W`). */
        const val NEW_BOX_WIDTH = 360.0
    }

    class Factory(private val backend: Backend, private val store: SessionStore, private val media: MediaHooks = NoMediaHooks, private val updates: UpdateSource = NoUpdateSource) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = AppViewModel(backend, store, media = media, updates = updates) as T
    }
}
