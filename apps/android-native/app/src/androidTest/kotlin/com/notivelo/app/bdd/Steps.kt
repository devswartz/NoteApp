// The Android BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Phone layout (the emulator is a Pixel 6): no ribbon and no side panels, so ribbon.* and layout.* are not here (those features
// are not tagged @android). A step id missing here reports its scenarios as pending, never failed.
//
// Phone mapping of the vocabulary:
//   sidebar     the drawer (the top bar's menu button, or a swipe from the left edge on a page), closed again after a check;
//   page list   the section's page list (Notes › notebook › section) when it is on screen, else the drawer's tree;
//   page menu   the page bar's ⋯ (page-options); notifications the top bar's bell (rail-bell).
package com.notivelo.app.bdd

import android.view.KeyEvent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.performScrollTo
import com.notivelo.core.ContentNode
import com.notivelo.core.NodeKind
import org.json.JSONObject
import kotlin.math.abs

object Steps {
    val registry: Map<String, (BddWorld, List<String>) -> Unit> = HashMap<String, (BddWorld, List<String>) -> Unit>().apply {
        // Setup and app
        put("app.signed_in_sample") { w, _ -> signedIn(w) }
        put("app.restart") { w, _ -> w.restart(); waitForPage(w, null, BddWorld.LAUNCH_MS) }
        put("files.next_pick") { w, a -> com.notivelo.app.data.BddHooks.nextPicks.addLast(a[0]) }

        // Navigation and pages
        put("nav.open_notebook") { w, a -> openNotebook(w, a[0]) }
        put("nav.open_section") { w, a -> openSection(w, a[0]) }
        put("nav.open_page") { w, a -> openPage(w, a[0]) }
        put("nav.sidebar_has_notebook") { w, a -> sidebarHasNotebook(w, a[0]) }
        put("nav.page_list_has") { w, a -> pageList(w, a[0], present = true) }
        put("nav.page_list_lacks") { w, a -> pageList(w, a[0], present = false) }
        put("nav.page_is_open") { w, a -> waitForPage(w, a[0]) }
        put("nav.go_back") { w, _ -> goHistory(w, back = true) }
        put("nav.go_forward") { w, _ -> goHistory(w, back = false) }
        put("page.create") { w, _ -> createPage(w) }
        put("page.set_title") { w, a -> setTitle(w, a[0]) }
        put("page.rename_in_list") { w, a -> renameInList(w, a[0], a[1]) }
        put("page.open_menu") { w, _ -> openPageMenu(w) }
        put("page.saved") { w, _ -> w.waitUntil("the page to be saved", detail = { w.stateText() }) { w.state()["saved"] == "1" } }
        put("page.printouts") { w, a -> waitState(w, "printouts", a[0]) }

        // Menus
        put("menu.choose") { w, a -> menuChoose(w, a[0]) }
        put("menu.has") { w, a -> menuHas(w, a[0], present = true) }
        put("menu.lacks") { w, a -> menuHas(w, a[0], present = false) }

        // Editor
        put("edit.click_end_of_text") { w, a -> clickEndOfText(w, a[0]) }
        put("edit.caret_line_start") { w, a -> caretLineStart(w, a[0].toInt(), a[1]) }
        put("edit.click_after_image") { w, _ -> clickAfterImage(w) }
        put("edit.type") { w, a -> w.type(a[0]) }
        put("edit.press") { w, a -> press(w, a[0]) }
        put("edit.page_contains") { w, a -> w.waitUntil("the page to contain \"${a[0]}\"", detail = { pageTexts(w).joinToString(" | ").take(600) }) { pageTexts(w).any { t -> t.contains(a[0]) } } }
        put("edit.page_lacks") { w, a -> w.waitUntil("the page not to contain \"${a[0]}\"") { pageTexts(w).none { t -> t.contains(a[0]) } } }
        put("edit.box_line_count") { w, a -> boxLineCount(w, a[0], a[1].toInt()) }
        put("edit.box_line_reads") { w, a -> boxLineReads(w, a[0].toInt(), a[1], a[2]) }
        put("edit.line_after_image") { w, a -> lineAfterImage(w, a[0]) }
        put("edit.no_box_focused") { w, _ -> waitState(w, "caret", "none") }
        put("edit.count_text_boxes") { w, a -> waitState(w, "boxes", a[0]) }
        put("edit.count_bullets") { w, a -> waitState(w, "bullets", a[0]) }
        put("edit.count_numbered") { w, a -> waitState(w, "numbered", a[0]) }
        put("edit.count_tables") { w, a -> waitState(w, "tables", a[0]) }
        put("edit.count_images") { w, a -> waitState(w, "images", a[0]) }

        // Tasks
        put("task.shown") { w, a -> w.waitUntil("a task \"${a[0]}\" on the page", detail = { taskTitles(w).joinToString(" | ") }) { a[0] in taskTitles(w) } }
        put("task.count") { w, a -> waitState(w, "tasks", a[0]) }
        put("task.click_checkbox") { w, a -> w.tap(circle(w, a[0])) }
        put("task.press_checkbox") { w, a -> w.press(circle(w, a[0])) }
        put("task.release") { w, _ -> w.release() }
        put("task.done") { w, a -> taskState(w, a[0], "done") }
        put("task.not_done") { w, a -> taskState(w, a[0], "open") }
        put("task.click_title_end") { w, a -> clickTitleEnd(w, a[0]) }
        put("task.caret_in_title") { w, a -> caretInTitle(w, a[0]) }
        put("task.scroll_into_view") { w, a -> scrollTaskIntoView(w, a[0]) }
        put("page.note_scroll") { w, _ -> w.noted["scroll"] = stillScroll(w) }
        put("page.scroll_unchanged") { w, _ -> scrollUnchanged(w) }
        put("page.badge") { w, a -> badge(w, a[0]) }
        put("page.badge_none") { w, _ -> badge(w, null) }

        // Notifications
        put("inbox.open") { w, _ -> openInbox(w) }
        put("inbox.bell_unread") { w, a -> bell(w, a[0]) }
        put("inbox.bell_none") { w, _ -> bell(w, null) }
        put("inbox.mark_all") { w, _ -> w.tap(w.need("inbox-mark-all", "the Mark all read button")) }
        put("inbox.shows") { w, a -> w.waitUntil("the notification \"${a[0]}\"") { inboxRows(w).any { it.contains(a[0]) } } }
        put("inbox.lacks") { w, a -> w.waitUntil("no notification \"${a[0]}\"") { inboxRows(w).none { it.contains(a[0]) } } }
        put("inbox.show_read") { w, _ -> w.tap(w.need("inbox-show-read", "Show read")) }
        put("inbox.clear_read") { w, _ -> w.tap(w.need("inbox-clear-read", "the Clear read button")) }
        put("inbox.dismiss") { w, a -> dismissNotification(w, a[0]) }
    }

    // Setup ----------------------------------------------------------------------------------------------------------------

    private fun signedIn(w: BddWorld) {
        w.launch()
        waitForPage(w, "Welcome", BddWorld.LAUNCH_MS)
    }

    private var fixtureCache: JSONObject? = null

    /** The sample data, for where a page lives (names are unique in it). */
    private fun fixture(w: BddWorld): JSONObject = fixtureCache ?: JSONObject(w.inst.context.assets.open("sample-data.json").bufferedReader().use { it.readText() }).also { fixtureCache = it }

    /** The sample section a page title is in, or null (a page made by the scenario). */
    private fun sectionOfPage(w: BddWorld, title: String): String? {
        val nbs = fixture(w).getJSONArray("notebooks")
        for (i in 0 until nbs.length()) {
            val ss = nbs.getJSONObject(i).getJSONArray("sections")
            for (j in 0 until ss.length()) {
                val s = ss.getJSONObject(j)
                val ps = s.getJSONArray("pages")
                for (k in 0 until ps.length()) if (ps.getJSONObject(k).getString("title") == title) return s.getString("name")
            }
        }
        return null
    }

    // Navigation (the phone drills down: notebooks › notebook › section › page; back goes up) ---------------------------------

    private fun titleNode(w: BddWorld): SemanticsNode? = w.one("page-title")

    /** Waits until a page is open: [title] (or any) in the page title and in the readout. */
    private fun waitForPage(w: BddWorld, title: String?, timeout: Long = BddWorld.STEP_MS) {
        w.waitUntil(if (title == null) "a page to open" else "the page \"$title\" to be open", timeout, detail = { "title field: ${titleNode(w)?.let(w::textOf)}; ${w.stateText()}" }) {
            val t = titleNode(w)?.let(w::textOf)
            t != null && (title == null || (t == title && w.state()["title"] == title))
        }
    }

    private fun rowsWithText(w: BddWorld, prefix: String, text: String): List<SemanticsNode> =
        w.prefixed(prefix).filter { n -> w.textParts(n).any { it.trim() == text } }

    private fun notebookRows(w: BddWorld, name: String) = rowsWithText(w, "notebook-", name).filter { w.tagOf(it) != "notebook-picker" }

    private fun onSectionScreen(w: BddWorld, name: String): Boolean =
        titleNode(w) == null && w.one("page-add") != null && w.nodes(SemanticsMatcher.expectValue(SemanticsProperties.Text, listOf(androidx.compose.ui.text.AnnotatedString(name))), unmerged = true).isNotEmpty() &&
            rowsWithText(w, "section-row-", name).isEmpty()

    /** One step up the drill-down (the top bar's back on a page, the Back link on a list). */
    private fun back(w: BddWorld): Boolean {
        val b = w.one("phone-back") ?: w.one("phone-back-link") ?: return false
        w.tap(b)
        return true
    }

    /** The top bar's Back or Forward button (not the system Back): waits until it is on, then one tap. */
    private fun goHistory(w: BddWorld, back: Boolean) {
        closeDrawer(w)
        var button: SemanticsNode? = null
        w.waitUntil("the ${if (back) "Back" else "Forward"} button to be on") {
            button = w.one(if (back) "nav-back" else "nav-forward")?.takeIf { !it.config.contains(SemanticsProperties.Disabled) }
            button != null
        }
        w.tap(button!!)
    }

    private fun closeDrawer(w: BddWorld) {
        val scrim = w.one("drawer-scrim") ?: return
        val b = w.bounds(scrim)
        w.tap(scrim, Offset(b.width - 16f, b.height / 2))
        w.waitUntil("the drawer to close") { w.one("drawer-scrim") == null }
    }

    private fun openNotebook(w: BddWorld, name: String) {
        closeDrawer(w)
        repeat(8) {
            val row = notebookRows(w, name).firstOrNull()
            if (row != null) {
                w.tap(row)
                w.waitUntil("the notebook \"$name\" to open") { notebookRows(w, name).isEmpty() }
                return
            }
            if (!back(w)) throw AssertionError("no way back to the notebook list")
        }
        throw AssertionError("the notebook \"$name\" is not in the notebook list")
    }

    private fun openSection(w: BddWorld, name: String) {
        closeDrawer(w)
        repeat(10) {
            if (onSectionScreen(w, name)) return
            val row = rowsWithText(w, "section-row-", name).firstOrNull()
            val nb = w.prefixed("notebook-").firstOrNull { w.tagOf(it) != "notebook-picker" }
            when {
                row != null -> {
                    w.tap(row)
                    w.waitUntil("the section \"$name\" to open") { onSectionScreen(w, name) || titleNode(w) != null }
                }
                nb != null -> {
                    w.tap(nb)
                    w.waitUntil("the notebook to open") { w.prefixed("notebook-").none { w.tagOf(it) != "notebook-picker" } }
                }
                !back(w) -> throw AssertionError("no way to the section \"$name\"")
                else -> w.idle()
            }
        }
        if (!onSectionScreen(w, name)) throw AssertionError("could not open the section \"$name\"")
    }

    private fun openPage(w: BddWorld, title: String) {
        closeDrawer(w)
        var row = if (titleNode(w) == null) rowsWithText(w, "page-row-", title).firstOrNull() else null
        if (row == null) {
            val section = sectionOfPage(w, title)
            if (section != null) openSection(w, section) else back(w)
            w.waitUntil("the page \"$title\" in the page list") { rowsWithText(w, "page-row-", title).isNotEmpty() }
            row = rowsWithText(w, "page-row-", title).first()
        }
        w.tap(row)
        waitForPage(w, title)
    }

    private fun openDrawer(w: BddWorld) {
        if (w.one("drawer-scrim") != null) return
        val menu = w.one("phone-menu")
        if (menu != null) {
            w.tap(menu)
        } else {
            // On a page the top bar has Back: a swipe in from the left edge opens the drawer.
            val root = w.one("page-scroll") ?: throw AssertionError("no page and no menu button to open the drawer from")
            val b = w.bounds(root)
            w.drag(root, Offset(2f, b.height / 2), Offset(b.width * 0.6f, b.height / 2), 250)
        }
        w.waitUntil("the drawer to open") { w.one("notebook-picker") != null }
    }

    private fun sidebarHasNotebook(w: BddWorld, name: String) {
        openDrawer(w)
        w.waitUntil("the drawer to show the notebook \"$name\"", detail = { w.one("notebook-picker")?.let(w::textOf).orEmpty() }) {
            w.one("notebook-picker")?.let { n -> w.textOf(n).contains(name) || w.textsUnder(n).any { it.contains(name) } } == true
        }
        closeDrawer(w)
    }

    private fun pageListTitles(w: BddWorld): List<String> = w.prefixed("page-row-").map { n -> w.textParts(n).firstOrNull { it.isNotBlank() && !it.trim().all(Char::isDigit) }?.trim().orEmpty() }

    private fun pageList(w: BddWorld, title: String, present: Boolean) {
        if (w.prefixed("page-row-").isEmpty()) openDrawer(w)
        w.waitUntil("the page list ${if (present) "to have" else "not to have"} \"$title\"", detail = { pageListTitles(w).joinToString(" | ") }) {
            val titles = pageListTitles(w)
            titles.isNotEmpty() && (title in titles) == present
        }
    }

    private fun createPage(w: BddWorld) {
        val before = w.state()["title"]
        w.tap(w.need("page-add", "the page list's New page button"))
        w.waitUntil("the new page to open", detail = { w.stateText() }) { titleNode(w) != null && w.state()["title"] == "" && before != null }
    }

    private fun focusField(w: BddWorld, n: SemanticsNode, what: String) {
        w.tap(n)
        // The focused text field (the tag may sit on a wrapper around it).
        w.waitUntil("$what to have the keyboard") {
            w.nodes(SemanticsMatcher("focused text field") { x -> x.config.getOrNull(SemanticsProperties.Focused) == true && x.config.getOrNull(SemanticsProperties.EditableText) != null }, unmerged = true).isNotEmpty()
        }
    }

    private fun setTitle(w: BddWorld, title: String) {
        focusField(w, w.need("page-title", "the page title"), "the page title")
        w.key(KeyEvent.KEYCODE_A, BddWorld.CTRL)
        w.type(title)
        w.waitUntil("the title field to read \"$title\"", detail = { "field: ${titleNode(w)?.let(w::textOf)}; ${w.stateText()}" }) { titleNode(w)?.let(w::textOf) == title }
        w.key(KeyEvent.KEYCODE_ENTER)
        w.waitUntil("the page title \"$title\" to be kept (after Enter)", detail = { "field: ${titleNode(w)?.let(w::textOf)}; ${w.stateText()}" }) { w.state()["title"] == title }
    }

    private fun renameInList(w: BddWorld, from: String, to: String) {
        openDrawer(w)
        w.waitUntil("\"$from\" in the drawer's page list") { rowsWithText(w, "page-row-", from).isNotEmpty() }
        val row = rowsWithText(w, "page-row-", from).first()
        val id = w.tagOf(row)!!.removePrefix("page-row-")
        // The row's ⋯ (shown on phones; not hover-only).
        w.tap(w.need("page-more-$id", "the page row's ⋯"))
        w.tap(w.need("menu-rename", "Rename in the row menu"))
        focusField(w, w.need("tree-name", "the name field"), "the name field")
        w.key(KeyEvent.KEYCODE_A, BddWorld.CTRL)
        w.type(to)
        w.tap(w.need("tree-confirm", "the Rename button"))
        w.waitUntil("the rename dialog to close") { w.one("tree-name") == null }
    }

    // Menus ------------------------------------------------------------------------------------------------------------------

    /** Waits until the open popup's items stand still (two equal places 100 ms apart, bdd.md section 11 rule 7). */
    private fun menuStill(w: BddWorld, anchorTag: String) {
        var last: androidx.compose.ui.geometry.Rect? = null
        var since = 0L
        w.waitUntil("the menu to stop moving") {
            val r = w.one(anchorTag)?.let(w::bounds)
            val now = android.os.SystemClock.uptimeMillis()
            if (r == null || r != last) {
                last = r
                since = now
                false
            } else now - since >= 100
        }
    }

    private fun openPageMenu(w: BddWorld) {
        closeDrawer(w)
        // Phones have two ⋯ in the page bar: the Tasks menu, then the page menu at the right end.
        w.waitUntil("the page's ⋯ button") { w.tagged("page-options").isNotEmpty() }
        w.tap(w.tagged("page-options").maxByOrNull { w.bounds(it).left }!!)
        w.need("page-option-share", "the page menu")
        menuStill(w, "page-option-share")
    }

    private fun menuItems(w: BddWorld, label: String): List<SemanticsNode> =
        w.nodes(SemanticsMatcher("menu item \"$label\"") { n ->
            val t = n.config.getOrNull(SemanticsProperties.TestTag).orEmpty()
            (t.startsWith("page-option-") || t.startsWith("menu-") || t.startsWith("task-menu")) &&
                n.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label }
        })

    private fun menuHas(w: BddWorld, label: String, present: Boolean) {
        if (present) {
            w.waitUntil("the open menu to have \"$label\"") { menuItems(w, label).isNotEmpty() }
        } else {
            menuStill(w, "page-option-share")
            if (menuItems(w, label).isNotEmpty()) throw AssertionError("the open menu has \"$label\"")
        }
    }

    private fun menuChoose(w: BddWorld, label: String) {
        w.waitUntil("\"$label\" in the open menu") { menuItems(w, label).isNotEmpty() }
        val item = menuItems(w, label).first()
        // The menu scrolls past 560 dp: bring the item into view first (a person scrolls to it).
        try { w.on(item).performScrollTo() } catch (e: Throwable) { }
        w.idle()
        w.tap(menuItems(w, label).first())
    }

    // Editor -----------------------------------------------------------------------------------------------------------------

    /** The texts of the page's boxes: drawn ones (Compose text under box-*), the box being edited (its view), a task title field. */
    private fun pageTexts(w: BddWorld): List<String> {
        val out = ArrayList<String>()
        for (b in w.prefixed("box-", unmerged = true)) out += w.textsUnder(b)
        w.editingText()?.let { t -> out += t.split('\n').map { it.replace(OBJ.toString(), "").trim() } }
        w.one("task-title-field", unmerged = true)?.let { out += w.textOf(it) }
        return out
    }

    private fun waitEditing(w: BddWorld, what: String) {
        w.waitUntil(what, detail = { w.stateText() }) {
            w.state()["caret"].let { it != null && it != "none" } && w.editingView()?.let { v -> var f = false; w.inst.runOnMainSync { f = v.isFocused }; f } == true
        }
    }

    /** A drawn text (unmerged Text node under a box) containing [text]. */
    private fun textNode(w: BddWorld, text: String): SemanticsNode? {
        for (b in w.prefixed("box-", unmerged = true)) {
            fun find(n: SemanticsNode): SemanticsNode? {
                if (n.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text.contains(text) }) return n
                for (c in n.children) find(c)?.let { return it }
                return null
            }
            find(b)?.let { return it }
        }
        return null
    }

    private fun clickEndOfText(w: BddWorld, text: String) {
        if (w.editingText()?.contains(text) == true) throw AssertionError("clicking inside the box being edited is not implemented on android")
        var node: SemanticsNode? = null
        w.waitUntil("the text \"$text\" on the page") { node = textNode(w, text); node != null }
        val n = node!!
        val s = w.textOf(n)
        val end = s.indexOf(text) + text.length
        val layout = w.textLayout(n) ?: throw AssertionError("no text layout for \"$text\"")
        val box = layout.getBoundingBox(end - 1)
        w.tap(n, Offset(minOf(box.right + 2f, n.size.width - 1f), (box.top + box.bottom) / 2), unmerged = true)
        waitEditing(w, "the box with \"$text\" to take the caret")
    }

    private fun caretLineStart(w: BddWorld, line: Int, text: String) {
        var node: SemanticsNode? = null
        w.waitUntil("the text \"$text\" on the page") { node = textNode(w, text); node != null }
        val n = node!!
        val layout = w.textLayout(n) ?: throw AssertionError("no text layout for \"$text\"")
        val box = layout.getBoundingBox(w.textOf(n).length - 1)
        w.tap(n, Offset(minOf(box.right + 2f, n.size.width - 1f), (box.top + box.bottom) / 2), unmerged = true)
        waitEditing(w, "the box with \"$text\" to take the caret")
        // The tap's own caret (placed by the editor a frame after it opens) first, so the keys below are not overtaken by it.
        var last: String? = null
        var since = 0L
        w.waitUntil("the caret to settle", detail = { w.stateText() }) {
            val c = w.state()["caret"]
            val now = android.os.SystemClock.uptimeMillis()
            if (c == null || c == "none" || c != last) {
                last = c
                since = now
                false
            } else now - since >= 300
        }
        // Moves in rounds, each judged on a caret that has stopped moving (300 ms the same): the emulator's editor sometimes
        // doesn't take Down onto an empty paragraph (run 49120045657: stuck at bx-blank:1:8) and sometimes moved one line too far
        // (run 49132335762: bx-blank:3:0). Down = End then Right, up = Home then Left, then Home on the right line.
        // Only a caret in the box counts: a readout read that comes back empty (no `caret`) or `none` is not a settled caret.
        // It used to be (seen = null with t0 = 0 counted as 300 ms still), and the round loop then stopped without a key
        // (release run 49287764201: no `drv:` in the trace, caret left at bx-blank:1:8).
        fun settled(): String? {
            var seen: String? = null
            var t0 = 0L
            try {
                w.waitUntil("the caret to stop moving", timeoutMs = 3000) {
                    val c = w.state()["caret"]?.takeIf { it != "none" }
                    val now = android.os.SystemClock.uptimeMillis()
                    when {
                        c == null -> { seen = null; false }
                        c != seen -> { seen = c; t0 = now; false }
                        else -> now - t0 >= 300
                    }
                }
            } catch (_: BddTimeout) {
            }
            return seen
        }
        // One round of keys from a settled caret, then the target is waited for before any other round (run 49192735542: a
        // round that had already put the caret on the blank line, 1:8 -> 2:0, was followed by another End+Right, 2:0 -> 3:0).
        // The driver's reading and keys go into the app's trace (`trace=` in the readout) beside the app's own caret moves.
        val target = ":$line:0"
        fun there() = w.state()["caret"]?.endsWith(target) == true
        for (round in 0 until line + 3) {
            val now = settled()
            val parts = now?.split(':').orEmpty()
            val cur = parts.getOrNull(1)?.toIntOrNull()
            if (cur == null) {
                // No caret read in this round: say so in the trace and read again in the next round (never a silent stop).
                com.notivelo.app.data.BddHooks.trace { "drv:no-caret($now)" }
                continue
            }
            val col = parts.getOrNull(2)?.toIntOrNull() ?: 0
            if (cur == line && col == 0) break
            com.notivelo.app.data.BddHooks.trace { "drv:$cur.$col" }
            when {
                cur == line -> w.key(KeyEvent.KEYCODE_MOVE_HOME)
                cur < line -> { w.key(KeyEvent.KEYCODE_MOVE_END); w.key(KeyEvent.KEYCODE_DPAD_RIGHT) }
                else -> { w.key(KeyEvent.KEYCODE_MOVE_HOME); w.key(KeyEvent.KEYCODE_DPAD_LEFT) }
            }
            try {
                w.waitUntil("the caret at the start of line $line", timeoutMs = 3000) { there() }
                break
            } catch (_: BddTimeout) {
            }
        }
        w.waitUntil("the caret at the start of line $line", detail = { w.stateText() }) { w.state()["caret"]?.endsWith(":$line:0") == true }
    }

    private fun clickAfterImage(w: BddWorld) {
        var img: SemanticsNode? = null
        w.waitUntil("the image to show") {
            img = w.nodes(SemanticsMatcher.expectValue(SemanticsProperties.Role, androidx.compose.ui.semantics.Role.Image), unmerged = true).firstOrNull()
            img != null
        }
        val i = img!!
        // Just right of its bottom-right corner, still inside its box (the static box: the click starts editing there).
        val d = w.density()
        w.tap(i, Offset(i.size.width + 8 * d, i.size.height - 4 * d), unmerged = true)
        waitEditing(w, "the image's box to take the caret")
    }

    private fun press(w: BddWorld, key: String) {
        when (key) {
            "Enter" -> w.key(KeyEvent.KEYCODE_ENTER)
            "Backspace" -> w.key(KeyEvent.KEYCODE_DEL)
            "Delete" -> w.key(KeyEvent.KEYCODE_FORWARD_DEL)
            "Tab" -> w.key(KeyEvent.KEYCODE_TAB)
            "Shift+Tab" -> w.key(KeyEvent.KEYCODE_TAB, BddWorld.SHIFT)
            "Escape" -> w.key(KeyEvent.KEYCODE_ESCAPE)
            "Mod+Z" -> w.key(KeyEvent.KEYCODE_Z, BddWorld.CTRL)
            "Mod+Shift+Z" -> w.key(KeyEvent.KEYCODE_Z, BddWorld.CTRL or BddWorld.SHIFT)
            "Mod+A" -> w.key(KeyEvent.KEYCODE_A, BddWorld.CTRL)
            else -> throw AssertionError("unknown key \"$key\"")
        }
    }

    /** The block lines of a box from the model (paragraphs, list items, task lines; an image is one line). */
    private fun modelLines(w: BddWorld, nodes: List<ContentNode>): List<String> {
        val tasks = w.backend().tasks("").associateBy { it.id }
        val out = ArrayList<String>()
        fun walk(n: ContentNode) {
            when (n.kind) {
                NodeKind.Paragraph, NodeKind.Heading, NodeKind.CodeBlock -> out += com.notivelo.app.data.BddBackend.textOf(n)
                NodeKind.Image -> out += OBJ.toString()
                NodeKind.TaskRef -> {
                    val id = n.attrs.firstOrNull { it.name == "taskId" }?.value as? com.notivelo.core.AttrValue.Text
                    out += tasks[id?.value]?.title.orEmpty()
                    n.children.forEach(::walk)
                }
                else -> n.children.forEach(::walk)
            }
        }
        nodes.forEach(::walk)
        return out
    }

    /** The lines of the box holding [text]: the box being edited from its view, else the model's. */
    private fun boxLines(w: BddWorld, text: String, fromModel: Boolean = false): List<String>? {
        if (!fromModel) {
            val t = w.editingText()
            if (t != null && t.contains(text)) return t.split('\n')
        }
        val pageId = currentPageId(w) ?: return null
        val info = w.backend().liveInfo(pageId) ?: return null
        for (c in info.content) {
            val lines = modelLines(w, c.nodes)
            if (lines.any { it.contains(text) }) return lines
        }
        return null
    }

    private fun currentPageId(w: BddWorld): String? {
        val title = w.state()["title"] ?: return null
        return w.backend().tree("").pages.firstOrNull { it.title == title }?.id
    }

    private fun boxLineCount(w: BddWorld, text: String, count: Int) {
        w.waitUntil("the box with \"$text\" to have $count lines", detail = { boxLines(w, text, true)?.joinToString(" / ").orEmpty() }) { boxLines(w, text, true)?.size == count }
    }

    private fun clean(s: String) = s.replace(OBJ, ' ').trim()

    private fun boxLineReads(w: BddWorld, line: Int, text: String, expected: String) {
        w.waitUntil("line $line of the box with \"$text\" to read \"$expected\"", detail = { boxLines(w, text)?.joinToString(" / ").orEmpty() }) {
            boxLines(w, text)?.getOrNull(line - 1)?.let(::clean) == expected
        }
    }

    private fun lineAfterImage(w: BddWorld, expected: String) {
        fun after(lines: List<String>): String? {
            val i = lines.indexOfFirst { it.contains(OBJ) && it.replace(OBJ.toString(), "").isBlank() }
            return if (i < 0) null else lines.getOrNull(i + 1)?.let(::clean)
        }
        w.waitUntil("the line after the image to read \"$expected\"", detail = { w.editingText()?.replace("\n", " / ").orEmpty() }) {
            val view = w.editingText()?.split('\n')
            val fromView = view?.let(::after)
            if (fromView != null) fromView == expected else {
                val id = currentPageId(w)
                val info = id?.let { w.backend().liveInfo(it) }
                info?.content?.any { after(modelLines(w, it.nodes)) == expected } == true
            }
        }
    }

    private fun waitState(w: BddWorld, key: String, value: String) {
        w.waitUntil("$key=$value", detail = { w.stateText() }) { w.state()[key] == value }
    }

    // Tasks ------------------------------------------------------------------------------------------------------------------

    private fun taskTitles(w: BddWorld): List<String> {
        val out = ArrayList<String>()
        for (n in w.prefixed("task-title:", unmerged = true)) out += w.textOf(n)
        w.one("task-title-field", unmerged = true)?.let { out += w.textOf(it) }
        w.editingText()?.let { t -> out += t.split('\n').map(::clean) }
        return out
    }

    /** The drawn title node of the task titled [title]. */
    private fun titleNodeOf(w: BddWorld, title: String): SemanticsNode {
        var n: SemanticsNode? = null
        w.waitUntil("the task \"$title\" on the page", detail = { taskTitles(w).joinToString(" | ") }) {
            n = w.prefixed("task-title:", unmerged = true).firstOrNull { w.textOf(it) == title }
            n != null
        }
        return n!!
    }

    private fun taskId(w: BddWorld, title: String): String = w.tagOf(titleNodeOf(w, title))!!.removePrefix("task-title:")

    private fun circle(w: BddWorld, title: String): SemanticsNode = w.need("task-circle-${taskId(w, title)}", "the checkbox of \"$title\"", unmerged = true)

    private fun taskState(w: BddWorld, title: String, state: String) {
        val id = taskId(w, title)
        w.waitUntil("task \"$title\" to be $state", detail = { w.one("task-circle-$id", unmerged = true)?.config?.getOrNull(SemanticsProperties.StateDescription).orEmpty() }) {
            w.one("task-circle-$id", unmerged = true)?.config?.getOrNull(SemanticsProperties.StateDescription) == state
        }
    }

    private fun clickTitleEnd(w: BddWorld, title: String) {
        val n = titleNodeOf(w, title)
        val layout = w.textLayout(n) ?: throw AssertionError("no text layout for the task title \"$title\"")
        val box = layout.getBoundingBox(title.length - 1)
        // Exactly one click, just right of the last character (bdd.md: no retry, no double-click).
        w.tap(n, Offset(minOf(box.right + 2f, n.size.width - 1f), (box.top + box.bottom) / 2), unmerged = true)
    }

    private fun caretInTitle(w: BddWorld, title: String) {
        w.waitUntil("the caret at the end of the title of \"$title\"", detail = {
            val f = w.one("task-title-field", unmerged = true)
            "field=${f?.let(w::textOf)} sel=${f?.config?.getOrNull(SemanticsProperties.TextSelectionRange)} focused=${f?.config?.getOrNull(SemanticsProperties.Focused)}; ${w.stateText()}"
        }) {
            val f = w.one("task-title-field", unmerged = true) ?: return@waitUntil false
            val sel = f.config.getOrNull(SemanticsProperties.TextSelectionRange)
            w.textOf(f) == title && sel != null && sel.collapsed && sel.end == title.length && f.config.getOrNull(SemanticsProperties.Focused) == true
        }
    }

    private fun scrollOf(w: BddWorld): Float {
        val n = w.one("page-scroll") ?: throw AssertionError("no page scroller")
        val r = n.config.getOrNull(SemanticsProperties.VerticalScrollAxisRange) ?: throw AssertionError("the page scroller has no scroll range")
        return r.value()
    }

    /** The scroll position once it stands still (equal for 300 ms), in px. */
    private fun stillScroll(w: BddWorld): Float {
        var last = Float.NaN
        var since = 0L
        w.waitUntil("the page to stop scrolling") {
            val v = scrollOf(w)
            val now = android.os.SystemClock.uptimeMillis()
            if (v != last) {
                last = v
                since = now
                false
            } else now - since >= 300
        }
        return last
    }

    private fun scrollTaskIntoView(w: BddWorld, title: String) {
        val scroller = w.need("page-scroll", "the page")
        val view = w.bounds(scroller)
        fun inView(): Boolean {
            val n = w.prefixed("task-title:", unmerged = true).firstOrNull { w.textOf(it) == title } ?: return false
            val b = w.bounds(n)
            return b.top >= view.top + 8 && b.bottom <= view.bottom - 8
        }
        var swipes = 0
        while (!inView()) {
            if (swipes++ > 40) throw AssertionError("task \"$title\" did not come into view after 40 swipes")
            // A finger swipe up, in the middle of the page (not a programmatic scroll).
            w.drag(scroller, Offset(view.width * 0.75f, view.height * 0.7f), Offset(view.width * 0.75f, view.height * 0.3f), 300)
            stillScroll(w)
        }
        if (scrollOf(w) <= 0f) throw AssertionError("the page did not scroll")
    }

    private fun scrollUnchanged(w: BddWorld) {
        val noted = w.noted["scroll"] as? Float ?: throw AssertionError("no scroll position was noted")
        val px = 2 * w.density()
        // Checked now and again for 500 ms (a late jump fails): a stability check, not a wait for something to happen.
        val end = android.os.SystemClock.uptimeMillis() + 500
        do {
            w.idle()
            val v = scrollOf(w)
            if (abs(v - noted) > px) throw AssertionError("the page scrolled from $noted px to $v px")
            Thread.sleep(50)
        } while (android.os.SystemClock.uptimeMillis() < end)
    }

    private fun badge(w: BddWorld, count: String?) {
        w.waitUntil(if (count == null) "the page tasks badge to show no count" else "the page tasks badge to show $count", detail = {
            w.one("page-tasks-button")?.let { n -> "texts=${w.textsUnder(n)} merged=${w.textOf(n)}" }.orEmpty()
        }) {
            val n = w.one("page-tasks-button") ?: return@waitUntil false
            val texts = w.tagged("page-tasks-button", unmerged = true).flatMap { w.textsUnder(it) } + w.textOf(n)
            if (count == null) texts.all { it.isBlank() } else texts.any { it.trim() == count }
        }
    }

    // Notifications ----------------------------------------------------------------------------------------------------------

    private fun bell(w: BddWorld, count: String?) {
        w.waitUntil(if (count == null) "the bell to show no unread count" else "the bell to show $count unread", detail = {
            w.one("rail-bell")?.let { n -> "texts=${w.textsUnder(n)} desc=${n.config.getOrNull(SemanticsProperties.ContentDescription)}" }.orEmpty()
        }) {
            val n = w.one("rail-bell", unmerged = true) ?: return@waitUntil false
            val texts = w.textsUnder(n).map { it.trim() }.filter { it.isNotEmpty() }
            if (count == null) texts.isEmpty() else count in texts
        }
    }

    private fun openInbox(w: BddWorld) {
        closeDrawer(w)
        w.tap(w.need("rail-bell", "the notifications bell"))
        w.waitUntil("the notifications to show") { w.prefixed("inbox-item-").isNotEmpty() || w.one("inbox-caught-up") != null }
    }

    private fun inboxRows(w: BddWorld): List<String> = w.prefixed("inbox-item-").map { n -> (listOf(w.textOf(n)) + w.textsUnder(n)).joinToString(" ") }

    /** The row's × (`inbox-dismiss-<id>`, beside the row `inbox-item-<id>`), not a swipe (a swipe only marks it read). */
    private fun dismissNotification(w: BddWorld, text: String) {
        var id: String? = null
        w.waitUntil("the notification \"$text\"", detail = { inboxRows(w).joinToString(" | ") }) {
            val row = w.prefixed("inbox-item-").firstOrNull { n -> (listOf(w.textOf(n)) + w.textsUnder(n)).joinToString(" ").contains(text) }
            id = row?.let(w::tagOf)?.removePrefix("inbox-item-")
            id != null
        }
        w.tap(w.need("inbox-dismiss-$id", "the Dismiss button of \"$text\""))
    }

    private const val OBJ = '￼'
}
