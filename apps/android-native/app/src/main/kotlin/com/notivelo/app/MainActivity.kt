package com.notivelo.app

import android.content.pm.ApplicationInfo
import android.os.Bundle
import androidx.fragment.app.FragmentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BddHooks
import com.notivelo.app.data.MemorySessionStore
import com.notivelo.app.data.OfflineBackend
import com.notivelo.app.look.LookRoot
import com.notivelo.app.look.NotiveloTheme
import com.notivelo.app.look.ThemeMode
import com.notivelo.app.look.pal
import com.notivelo.app.media.LocalMedia
import com.notivelo.app.media.MediaPickers
import com.notivelo.app.media.openWithSystem
import com.notivelo.app.ui.NotiveloRoot

class MainActivity : FragmentActivity() {
    /** Debug builds only: `--es source offline` opens a sample page with no server (OfflineBackend; the UI tests use it). */
    private val offline: Boolean by lazy {
        applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && intent.getStringExtra("source") == "offline"
    }

    /**
     * Debug builds only: `--es source bdd` (+ `--es bdd_session <id>`) opens the BDD sample data (docs/testing/bdd.md section 6,
     * data/BddHooks.kt), no server. A session keeps its data for the process, so a relaunch with the same id is a restart.
     */
    private val bdd: BddHooks.Session? by lazy {
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && intent.getStringExtra("source") == "bdd") {
            BddHooks.session(intent.getStringExtra("bdd_session") ?: "default")
        } else null
    }

    /** A test source (offline or BDD): no sync, no system hooks, no links from outside. */
    private val testSource: Boolean get() = offline || bdd != null

    private fun versionName(): String = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "0.0.0" } catch (e: Exception) { "0.0.0" }

    private val model: AppViewModel by viewModels {
        val app = application as NotiveloApp
        val b = bdd
        if (b != null) AppViewModel.Factory(b.backend, b.store)
        else if (offline) AppViewModel.Factory(OfflineBackend(), MemorySessionStore(refreshToken = "offline-token")) else AppViewModel.Factory(app.backend, app.store, app.media, com.notivelo.app.data.HttpUpdateSource(versionName()))
    }

    /** Local-first sync (M7): sync when the app comes to the front and when the network comes back. Not for the offline test source. */
    private var network: android.net.ConnectivityManager.NetworkCallback? = null

    /** A debug look scene (`--es lookState ...`) has no session: no sync. */
    private val lookMode: Boolean by lazy {
        applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 && intent.getStringExtra("lookState") != null
    }

    override fun onStart() {
        super.onStart()
        if (testSource || lookMode) return
        model.onForeground()
        if (network == null) {
            val cm = getSystemService(android.net.ConnectivityManager::class.java) ?: return
            val cb = object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(n: android.net.Network) {
                    runOnUiThread { model.onNetworkBack() }
                }
            }
            try {
                cm.registerDefaultNetworkCallback(cb)
                network = cb
            } catch (e: Exception) {
                // Too many callbacks or no permission: foreground and the timer still sync.
            }
        }
    }

    override fun onStop() {
        super.onStop()
        if (testSource || lookMode) return
        model.onBackground()
        network?.let { cb -> try { getSystemService(android.net.ConnectivityManager::class.java)?.unregisterNetworkCallback(cb) } catch (e: Exception) { } }
        network = null
    }

    /**
     * Hardware shortcuts (Ctrl+K and the rest, ui/palette/ShellKeys.kt) get the key before any view, native text views included. The
     * plain keys (`q`, `g t`) only when the focused view takes no text: a box, or a Compose text field (its view reports an editor then).
     */
    /** Touches and hardware keys: the activity that keeps unlocked locked pages unlocked (typing on the screen keyboard: BoxInputConnection). */
    override fun onUserInteraction() {
        super.onUserInteraction()
        com.notivelo.app.ui.workspace.LockIdle.note()
    }

    override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean =
        com.notivelo.app.ui.palette.ShellKeyDispatcher.handle(event) { currentFocus?.onCheckIsTextEditor() == true } || super.dispatchKeyEvent(event)

    private val links by lazy {
        com.notivelo.app.ui.palette.DeepLinkFollower(model) { Toast.makeText(this, "You don’t have access to that workspace.", Toast.LENGTH_SHORT).show() }
    }

    /** A link into the app (notivelo://, the web address): kept until signed in and the workspace's tree is read, then followed. */
    private fun followLinks(i: android.content.Intent?) {
        val data = i?.takeIf { it.action == android.content.Intent.ACTION_VIEW }?.dataString ?: return
        // The browser coming back from "Sign in with <core>" (com.devswartz.notivelo:/oauth/callback?code=…).
        if (data.startsWith(com.notivelo.app.ui.auth.CORE_CALLBACK_PREFIX)) {
            model.auth.finishCoreSignIn(data)
            return
        }
        // Invite links (with the emailed #e= proof) are kept through sign-up and confirmation (ui/auth/InviteController.kt).
        if (!testSource && model.takeInvite(data)) return
        val link = com.notivelo.app.ui.palette.DeepLink.parse(data) ?: return
        links.set(link)
        lifecycleScope.launch { model.state.first { links.onState(it) } }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        followLinks(intent)
        if (!testSource) com.notivelo.app.system.ShareIntake.take(intent)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as NotiveloApp
        val mode = when (app.store.theme) {
            "light" -> ThemeMode.Light
            "dark" -> ThemeMode.Dark
            "system" -> ThemeMode.System
            else -> ThemeMode.Hybrid
        }
        // Debug builds can open a look scene without a server: adb shell am start -n <id>/com.notivelo.app.MainActivity --es lookState notes-home
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        val look = if (debuggable) intent.getStringExtra("lookState") else null
        if (offline) {
            lifecycleScope.launch {
                model.state.first { it.tree != null }
                model.openPage(OfflineBackend.PAGE_ID)
            }
        }
        val b = bdd
        if (b != null && !b.started) {
            // The first launch of a BDD session opens Sample notebook > Work > Welcome; a restart keeps what was open.
            b.started = true
            lifecycleScope.launch {
                model.state.first { it.tree != null }
                model.openPage(com.notivelo.app.data.BddBackend.WELCOME)
            }
        }
        followLinks(intent)
        // Shared text (share sheet > Notivelo): ui/system/ShareHost.kt asks Add as task or Save as note.
        if (!testSource && look == null && savedInstanceState == null) com.notivelo.app.system.ShareIntake.take(intent)
        // Reminders, badge, widget (system/): not for look scenes or the offline test source.
        if (!testSource && look == null) com.notivelo.app.system.SystemSync(this, model, app.backend, app.store).start()
        setContent {
            if (look != null) {
                LookRoot(look)
            } else {
                val state by model.state.collectAsStateWithLifecycle()
                NotiveloTheme(com.notivelo.app.ui.settings.Accents.themeMode(state.account.theme), state.account.accent) {
                    SystemBars()
                    val bddMedia = androidx.compose.runtime.remember {
                        bdd?.let { s -> com.notivelo.app.media.MediaCache(java.io.File(cacheDir, "bdd-media-" + System.identityHashCode(s.backend)), fetch = { src: String -> s.backend.downloadFile(src).bytes }) }
                    }
                    CompositionLocalProvider(LocalMedia provides (if (bdd != null) bddMedia else if (offline) null else app.media.cache)) {
                        NotiveloRoot(state = state, actions = model, onSignIn = model::signIn)
                        MediaPickers(state.pickRequest, model::clearPickRequest, model::uploadMedia)
                        bdd?.let { com.notivelo.app.data.BddPageState(state, it.backend, intent.getStringExtra("bdd_session") ?: "default") }
                        val context = LocalContext.current
                        LaunchedEffect(state.openFile) {
                            val f = state.openFile ?: return@LaunchedEffect
                            if (!openWithSystem(context, f)) Toast.makeText(context, "No app can open this file.", Toast.LENGTH_SHORT).show()
                            model.clearOpenFile()
                        }
                    }
                }
            }
        }
    }
}

/** Dark icons on a light palette, light icons on a dark one. */
@Composable
private fun SystemBars() {
    val view = LocalView.current
    val dark = pal().dark
    SideEffect {
        val window = (view.context as? android.app.Activity)?.window ?: return@SideEffect
        val controller = WindowCompat.getInsetsController(window, view)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }
}
