package com.notivelo.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.pal
import com.notivelo.app.ui.phone.PhoneShell
import com.notivelo.app.ui.tablet.TabletShell

/** Above this width (dp) the app uses the tablet shell, as the web does (LOOK.md 0.1). */
const val TABLET_MIN_WIDTH = 761

/** The sidebar starts open from this width up, closed below (first run, LOOK.md 3.1). */
const val SIDEBAR_OPEN_MIN_WIDTH = 900

/**
 * Sign-in, or the shell for the width: phone (top bar, tab bar, drawer) or tablet (ribbon, rail, sidebar).
 * [handleBack] is off in the screenshot tests, which have no activity to back out of.
 */
@Composable
fun NotiveloRoot(
    state: AppState,
    actions: ShellActions,
    modifier: Modifier = Modifier,
    onSignIn: (server: String, email: String, password: String) -> Unit = { _, _, _ -> },
    initialDrawerOpen: Boolean = false,
    initialSidebarOpen: Boolean? = null,
    emailFocusedLook: Boolean = false,
    handleBack: Boolean = true,
    scrollPx: Int = 0,
) {
    val p = pal()
    val context = androidx.compose.ui.platform.LocalContext.current
    val shellUi = remember { com.notivelo.app.ui.palette.ShellUi(com.notivelo.app.ui.palette.ShellPrefs(context)) }
    shellUi.theme = state.account.theme
    // The app lock: the device check needs the activity; the cover goes over everything while locked; going to the background starts the minute.
    val activity = remember(context) { generateSequence(context) { (it as? android.content.ContextWrapper)?.baseContext }.filterIsInstance<androidx.fragment.app.FragmentActivity>().firstOrNull() }
    shellUi.activity = activity
    if (activity != null) {
        shellUi.appLock.asker = { reason, done -> com.notivelo.app.ui.palette.DeviceCheck.ask(activity, reason, done) }
        com.notivelo.app.data.DeviceBiometrics.asker = shellUi.appLock.asker
        com.notivelo.app.data.DeviceBiometrics.isAvailable = com.notivelo.app.ui.palette.DeviceCheck.available(activity)
        shellUi.appLock.available = remember(activity) { com.notivelo.app.ui.palette.DeviceCheck.available(activity) }
        val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
        androidx.compose.runtime.DisposableEffect(lifecycle) {
            val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
                when (event) {
                    androidx.lifecycle.Lifecycle.Event.ON_STOP -> shellUi.appLock.onStop(android.os.SystemClock.elapsedRealtime())
                    androidx.lifecycle.Lifecycle.Event.ON_START -> shellUi.appLock.onStart(android.os.SystemClock.elapsedRealtime())
                    else -> {}
                }
            }
            lifecycle.addObserver(observer)
            onDispose { lifecycle.removeObserver(observer) }
        }
        // A locked or lock-enabled app is hidden from the recent-apps screen.
        androidx.compose.runtime.SideEffect {
            if (shellUi.appLock.enabled) activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
            else activity.window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        }
    }
    BoxWithConstraints(modifier.fillMaxSize().background(p.bg)) {
        val tablet = maxWidth >= TABLET_MIN_WIDTH.dp
        // Back and Forward record the phone's places or the tablet's (data/NavBack.kt); said again after a sign-out reset the state.
        androidx.compose.runtime.LaunchedEffect(tablet, state.phoneLayout) { actions.setPhoneLayout(!tablet) }
        val dragBadge = remember { com.notivelo.app.ui.pages.DragBadgeState() }
        CompositionLocalProvider(LocalWorkspaceLooks provides state.workspaceLooks, com.notivelo.app.ui.palette.LocalShellUi provides shellUi, com.notivelo.app.edit.LocalPageActions provides actions, com.notivelo.app.ui.pages.LocalDragBadge provides dragBadge, com.notivelo.app.ui.pages.LocalPagePicks provides remember(state.pages.selecting, state.pages.selectedPages) { com.notivelo.app.ui.pages.PagePicks(state.pages.selecting, state.pages.selectedPages) }, com.notivelo.app.ui.notifications.LocalInbox provides com.notivelo.app.ui.notifications.InboxLocal(state.account.inbox.unread, actions.account::openInbox)) {
        when (state.phase) {
            Phase.Loading -> Box(Modifier.fillMaxSize().background(p.bg))
            Phase.SignedOut -> CompositionLocalProvider(LocalPhone provides !tablet) {
                SignInScreen(
                    server = state.server, busy = state.signingIn, error = state.error,
                    onSignIn = onSignIn, emailFocusedLook = emailFocusedLook,
                    onRegister = actions.auth::register, onClearError = actions.auth::clearError,
                    invited = state.invite != null, invitedEmail = state.invite?.email,
                    coreName = state.auth.coreName, onLoadCore = actions.auth::loadCoreSignIn, onCoreSignIn = actions.auth::startCoreSignIn,
                    passwords = state.auth.passwords, coreSignUp = state.auth.coreSignUp, onCoreSignUp = actions.auth::startCoreSignUp,
                )
            }
            Phase.SignedIn -> if (state.user?.emailVerified == false) {
                CompositionLocalProvider(LocalPhone provides !tablet) {
                    com.notivelo.app.ui.auth.CheckEmailScreen(state.user?.email.orEmpty(), state.auth, actions.auth, actions::signOut)
                }
            } else if (tablet) {
                var sidebarOpen by rememberSaveable { mutableStateOf(initialSidebarOpen ?: (maxWidth >= SIDEBAR_OPEN_MIN_WIDTH.dp)) }
                shellUi.toggleSidebar = { sidebarOpen = !sidebarOpen }
                TabletShell(state, actions, sidebarOpen, { sidebarOpen = it }, scrollPx = scrollPx)
            } else {
                var drawerOpen by rememberSaveable { mutableStateOf(initialDrawerOpen) }
                if (handleBack) {
                    val notes = state.tab == com.notivelo.app.data.Tab.Notes
                    val canGoBack = state.settings != null || state.membersScreen != null || state.taskDetailId != null || (notes && (state.pageId != null || state.sectionId != null || state.phoneNotebookId != null))
                    BackHandler(enabled = drawerOpen || canGoBack) {
                        if (state.settings != null) actions.settingsBack() else if (state.membersScreen != null) actions.closeMembers() else if (drawerOpen) drawerOpen = false else if (state.taskDetailId != null) actions.openTask(null) else actions.back()
                    }
                }
                shellUi.toggleSidebar = { drawerOpen = !drawerOpen }
                PhoneShell(state, actions, drawerOpen, { drawerOpen = it }, scrollPx = scrollPx)
            }
        }
        if (handleBack && state.phase == Phase.SignedIn) BackHandler(enabled = state.search != null) { actions.closeSearch() }
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.palette.ShellKeyHost(state, actions, shellUi)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.palette.AppLockCover(shellUi.appLock)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.system.ShareHost(state, actions, shellUi.appLock.locked)
        if (state.phase == Phase.SignedIn && shellUi.shortcutsOpen) com.notivelo.app.ui.palette.ShortcutsOverlay { shellUi.shortcutsOpen = false }
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.notifications.InboxHost(state, actions)
        // The return toast (missed @mentions, and Catch up after a long time away; one toast, never two) takes the update toast's place while it shows (the update one is sticky and comes back after).
        val mention = state.account.inbox.mention
        if (state.phase == Phase.SignedIn && mention != null) com.notivelo.app.ui.notifications.MentionToast(mention, actions.account::openMention, actions.account::dismissMention, onNeverAgain = actions.account::catchUpToastOff, modifier = Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding().padding(start = 12.dp, end = 12.dp, bottom = if (tablet) 72.dp else 132.dp))
        else if (state.phase == Phase.SignedIn && state.auth.signedUp && state.user != null) SignedInAsToast(state.user?.email.orEmpty(), onSignOut = { actions.auth.dismissSignedUp(); actions.signOut() }, onClose = actions.auth::dismissSignedUp, modifier = Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding().padding(start = 12.dp, end = 12.dp, bottom = if (tablet) 72.dp else 132.dp))
        else if (state.phase == Phase.SignedIn) UpdateToastHost(state.update, actions::dismissUpdate, Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding().padding(bottom = if (tablet) 72.dp else 132.dp))
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.workspace.NewWorkspaceDialog(state, actions)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.workspace.JoinInviteDialog(state, actions)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.workspace.LockedPagesHost(state, actions)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.pages.PageSelectHost(state, actions, !tablet, handleBack, Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding())
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.pages.DragBadgeHost(dragBadge)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.pages.TreeHost(state, actions)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.settings.FeedbackHost(state, actions)
        if (state.phase == Phase.SignedIn) com.notivelo.app.ui.share.AccessRequestHost(state, actions)
        state.quickAdd?.let { q ->
            if (state.phase == Phase.SignedIn) com.notivelo.app.ui.tasks.QuickAddSheet(state, actions, q)
        }
        if (state.phase == Phase.SignedIn) SignOutHost(state.signingOut, actions, Modifier.align(androidx.compose.ui.Alignment.BottomCenter).navigationBarsPadding().padding(bottom = if (tablet) 72.dp else 132.dp))
        }
    }
}
