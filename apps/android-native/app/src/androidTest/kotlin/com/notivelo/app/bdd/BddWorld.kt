package com.notivelo.app.bdd

import android.content.Intent
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.click
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.notivelo.app.MainActivity
import com.notivelo.app.data.BddHooks
import com.notivelo.app.edit.BoxTextView
import java.io.File
import java.util.UUID

/** Thrown when a wait runs out: says what it waited for and what was there. */
class BddTimeout(message: String) : AssertionError(message)

/**
 * Per-scenario state of the Android driver (docs/testing/bdd.md section 8): the Compose test rule, the activity (debug app with
 * `source=bdd` and this scenario's `bdd_session`), and the helpers the steps share. Everything a When-step does goes through real
 * input: taps, presses and drags through the Compose test input (real pointer events), key events through the window. Then-steps read the real
 * elements' semantics, or the `bdd-page-state` readout for counts, caret and save state.
 */
class BddWorld(val feature: BddFeature, val scenario: String, val attempt: Int) {
    /** Values noted by one step and checked by a later one (scroll position …). */
    val noted: MutableMap<String, Any?> = mutableMapOf()

    /** Set by the driver once it has an app; called on failure with the screenshot file. */
    var screenshot: ((File) -> Unit)? = null

    /** Set by the driver: closes the activity and removes the session's data. */
    var close: (() -> Unit)? = null

    lateinit var compose: ComposeTestRule

    val inst = InstrumentationRegistry.getInstrumentation()
    val device: UiDevice = UiDevice.getInstance(inst)
    val session: String = UUID.randomUUID().toString()
    var activity: ActivityScenario<MainActivity>? = null

    // Launch -------------------------------------------------------------------------------------------------------------

    /** Waits until no MainActivity of an earlier scenario is still alive (it is singleTask). */
    private fun waitForNoActivity() {
        val end = SystemClock.uptimeMillis() + LAUNCH_MS
        while (true) {
            var alive = 0
            inst.runOnMainSync {
                val reg = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                for (stage in androidx.test.runner.lifecycle.Stage.values()) {
                    if (stage == androidx.test.runner.lifecycle.Stage.DESTROYED) continue
                    alive += reg.getActivitiesInStage(stage).count { it is MainActivity }
                }
            }
            if (alive == 0) return
            if (SystemClock.uptimeMillis() > end) throw BddTimeout("an earlier MainActivity is still alive after ${LAUNCH_MS / 1000} s")
            Thread.sleep(50)
        }
    }

    fun launch() {
        waitForNoActivity()
        val ctx = inst.context
        BddHooks.fixture = ctx.assets.open("sample-data.json").bufferedReader().use { it.readText() }
        BddHooks.fixtureFile = { name -> try { ctx.assets.open(name).use { it.readBytes() } } catch (e: Exception) { null } }
        val intent = Intent(inst.targetContext, MainActivity::class.java)
            .putExtra("source", "bdd")
            .putExtra("bdd_session", session)
        activity = ActivityScenario.launch(intent)
        screenshot = { f -> device.takeScreenshot(f) }
        close = {
            activity?.close()
            activity = null
            BddHooks.forget(session)
            BddHooks.nextPicks.clear()
        }
    }

    fun restart() {
        activity?.close()
        waitForNoActivity()
        val intent = Intent(inst.targetContext, MainActivity::class.java).putExtra("source", "bdd").putExtra("bdd_session", session)
        activity = ActivityScenario.launch(intent)
    }

    fun backend() = BddHooks.existing(session)?.backend ?: throw AssertionError("the BDD session has no data (the app was not launched)")

    // Waiting ------------------------------------------------------------------------------------------------------------

    fun idle() {
        try { compose.waitForIdle() } catch (e: Throwable) { }
    }

    /** Polls [cond] until true (no fixed sleeps: a 50 ms poll inside the wait). The error says what was waited for. */
    fun waitUntil(what: String, timeoutMs: Long = STEP_MS, detail: () -> String = { "" }, cond: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + timeoutMs
        var last: Throwable? = null
        while (true) {
            idle()
            val ok = try { cond() } catch (e: Throwable) { last = e; false }
            if (ok) return
            if (SystemClock.uptimeMillis() > end) {
                val more = try { detail() } catch (e: Throwable) { "" }
                throw BddTimeout("timed out after ${timeoutMs / 1000} s waiting for $what" + (if (more.isNotEmpty()) " ($more)" else "") + (last?.let { "; last error: $it" } ?: ""))
            }
            Thread.sleep(50)
        }
    }

    // Semantics ----------------------------------------------------------------------------------------------------------

    fun tagOf(n: SemanticsNode): String? = n.config.getOrNull(SemanticsProperties.TestTag)

    private fun rawNodes(matcher: SemanticsMatcher, unmerged: Boolean): List<SemanticsNode> =
        compose.onAllNodes(matcher, useUnmergedTree = unmerged).fetchSemanticsNodes(atLeastOneRootRequired = false)

    private fun topOf(n: SemanticsNode): Int {
        var x = n
        while (true) x = x.parent ?: return x.id
    }

    /** Nodes matching [matcher], leaving out the Compose roots of an earlier scenario's activity (its readout has another session). */
    fun nodes(matcher: SemanticsMatcher, unmerged: Boolean = false): List<SemanticsNode> {
        val found = rawNodes(matcher, unmerged)
        if (found.isEmpty()) return found
        val stale = rawNodes(SemanticsMatcher.expectValue(SemanticsProperties.TestTag, "bdd-page-state"), false)
            .filter { !it.config.getOrNull(SemanticsProperties.StateDescription).orEmpty().startsWith("session=$session;") }
            .map(::topOf).toSet()
        return if (stale.isEmpty()) found else found.filter { topOf(it) !in stale }
    }

    fun tagged(tag: String, unmerged: Boolean = false): List<SemanticsNode> = nodes(SemanticsMatcher.expectValue(SemanticsProperties.TestTag, tag), unmerged)

    fun tagStarts(prefix: String): SemanticsMatcher =
        SemanticsMatcher("testTag starts with $prefix") { n -> n.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true }

    fun prefixed(prefix: String, unmerged: Boolean = false): List<SemanticsNode> = nodes(tagStarts(prefix), unmerged)

    /** The node's own text (Text and EditableText), joined. */
    fun textOf(n: SemanticsNode): String {
        val parts = n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }
        val edit = n.config.getOrNull(SemanticsProperties.EditableText)?.text
        return (parts + listOfNotNull(edit)).joinToString("")
    }

    /** The node's texts one by one (a merged row has one per text it holds). */
    fun textParts(n: SemanticsNode): List<String> =
        n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } + listOfNotNull(n.config.getOrNull(SemanticsProperties.EditableText)?.text)

    /** Every text under [n] (unmerged tree), in order. */
    fun textsUnder(n: SemanticsNode): List<String> {
        val out = ArrayList<String>()
        fun walk(x: SemanticsNode) {
            val t = textOf(x)
            if (t.isNotEmpty()) out += t
            for (c in x.children) walk(c)
        }
        walk(n)
        return out
    }

    fun one(tag: String, unmerged: Boolean = false): SemanticsNode? = tagged(tag, unmerged).firstOrNull()

    fun need(tag: String, what: String = tag, unmerged: Boolean = false): SemanticsNode {
        var found: SemanticsNode? = null
        waitUntil(what) { found = one(tag, unmerged); found != null }
        return found!!
    }

    /** The node's bounds in its window, in px. */
    fun bounds(n: SemanticsNode): Rect = n.boundsInWindow

    fun textLayout(n: SemanticsNode): TextLayoutResult? {
        val action = n.config.getOrNull(SemanticsActions.GetTextLayoutResult) ?: return null
        val out = ArrayList<TextLayoutResult>()
        var ok = false
        inst.runOnMainSync { ok = action.action?.invoke(out) == true }
        return if (ok) out.firstOrNull() else null
    }

    /** The bdd-page-state readout as a map. */
    /** This scenario's readout (an activity of an earlier scenario may still be on its way out). */
    private fun readout(): String? = tagged("bdd-page-state").map { it.config.getOrNull(SemanticsProperties.StateDescription).orEmpty() }
        .firstOrNull { it.startsWith("session=$session;") }

    fun state(): Map<String, String> {
        val v = readout() ?: return emptyMap()
        return v.split(';').mapNotNull { kv -> kv.indexOf('=').takeIf { it > 0 }?.let { kv.substring(0, it) to kv.substring(it + 1) } }.toMap()
    }

    fun stateText(): String = readout() ?: "no readout for this session (${tagged("bdd-page-state").size} readout nodes)"

    // The box being edited (a native view over the core session) ------------------------------------------------------

    fun editingView(): BoxTextView? {
        var out: BoxTextView? = null
        fun find(v: View): BoxTextView? {
            if (v is BoxTextView && v.isShown) return v
            if (v is ViewGroup) for (i in 0 until v.childCount) find(v.getChildAt(i))?.let { return it }
            return null
        }
        activity?.onActivity { out = find(it.window.decorView) }
        return out
    }

    /** The text the edited box's view draws (its engine's frame), or null when no box is being edited. */
    fun editingText(): String? {
        val v = editingView() ?: return null
        var t: String? = null
        inst.runOnMainSync { t = try { v.input.engine.render().view.text } catch (e: Exception) { null } }
        return t
    }

    // Input --------------------------------------------------------------------------------------------------------------

    /** The interaction for one node found earlier (by its semantics id). */
    fun on(n: SemanticsNode, @Suppress("UNUSED_PARAMETER") unmerged: Boolean = false): SemanticsNodeInteraction {
        val m = SemanticsMatcher("node ${n.id}") { it.id == n.id }
        val inMerged = compose.onAllNodes(m, useUnmergedTree = false).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        return compose.onNode(m, useUnmergedTree = !inMerged)
    }

    /** One tap (down and up) at the node's centre, or at [at] (px from its top left). */
    fun tap(n: SemanticsNode, at: Offset? = null, unmerged: Boolean = false) {
        on(n, unmerged).performTouchInput { if (at == null) click() else click(at) }
        idle()
    }

    /** Down only, held until [release] (Android: touch down). */
    fun press(n: SemanticsNode, unmerged: Boolean = false) {
        val i = on(n, unmerged)
        i.performTouchInput { down(center) }
        pressed = i
        idle()
    }

    fun release() {
        val i = pressed ?: throw AssertionError("nothing is held down")
        i.performTouchInput { up() }
        pressed = null
        idle()
    }

    private var pressed: SemanticsNodeInteraction? = null

    /** A finger drag on the node from one point to another (node px) over [ms]. */
    fun drag(n: SemanticsNode, from: Offset, to: Offset, ms: Long = 400) {
        on(n).performTouchInput { swipe(from, to, ms) }
        idle()
    }

    fun longPress(n: SemanticsNode, unmerged: Boolean = false) {
        on(n, unmerged).performTouchInput { longClick() }
        idle()
    }

    fun type(s: String) {
        inst.sendStringSync(s)
        inst.waitForIdleSync()
        idle()
    }

    fun key(code: Int, meta: Int = 0) {
        val now = SystemClock.uptimeMillis()
        inst.sendKeySync(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0, meta))
        inst.sendKeySync(KeyEvent(now, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, code, 0, meta))
        inst.waitForIdleSync()
        idle()
    }

    fun density(): Float = inst.targetContext.resources.displayMetrics.density

    companion object {
        const val LAUNCH_MS = 60_000L
        const val STEP_MS = 10_000L
        const val CTRL = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        const val SHIFT = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
    }
}
