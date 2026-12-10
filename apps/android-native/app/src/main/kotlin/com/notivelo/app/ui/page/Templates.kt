package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notivelo.app.data.ShellActions
import com.notivelo.app.edit.Suggestions
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.tappable
import com.notivelo.core.BoxContent
import com.notivelo.core.PageBox
import com.notivelo.core.Section
import com.notivelo.core.TemplateInfo
import java.text.DateFormat
import java.util.Date

/** A built-in template (the web's `TEMPLATES`, Apple's `BuiltinTemplate`): its canvas version as the editor JSON the core inserts. */
class BuiltinTemplate(
    val id: String,
    val name: String,
    val description: String,
    val icon: String,
    /** The page title it gives a page that has none, from the long and the short date. */
    val title: (longDate: String, shortDate: String) -> String,
    private val boxes: (longDate: String) -> List<TBox>,
) {
    /** `{"type":"doc","content":[canvasBox...]}` with z 1, 2, 3 in order. */
    fun contentJson(longDate: String): String =
        obj("type" to str("doc"), "content" to arr(boxes(longDate).mapIndexed { i, b ->
            obj("type" to str("canvasBox"), "attrs" to obj("x" to num(b.x), "y" to num(b.y), "w" to num(b.w), "z" to "${i + 1}"), "content" to arr(b.content))
        }))
}

/** One box of a built-in template: place, width, blocks (JSON). */
class TBox(val x: Double, val y: Double, val w: Double, val content: List<String>)

// A tiny JSON writer for the built-ins (no JSON library in the JVM tests).
private fun str(s: String) = Suggestions.jsonString(s)
private fun num(d: Double) = if (d == Math.floor(d)) d.toLong().toString() else d.toString()
private fun obj(vararg kv: Pair<String, String>) = kv.joinToString(",", "{", "}") { (k, v) -> "${str(k)}:$v" }
private fun arr(items: List<String>) = items.joinToString(",", "[", "]")

private fun t(s: String, vararg marks: String) =
    if (marks.isEmpty()) obj("type" to str("text"), "text" to str(s)) else obj("type" to str("text"), "text" to str(s), "marks" to arr(marks.map { obj("type" to str(it)) }))
private fun p(vararg c: String) = if (c.isEmpty()) obj("type" to str("paragraph")) else obj("type" to str("paragraph"), "content" to arr(c.toList()))
private fun h(level: Int, s: String) = obj("type" to str("heading"), "attrs" to obj("level" to "$level"), "content" to arr(listOf(t(s))))
private fun item(kind: String, s: String, attrs: String? = null): String {
    val para = if (s.isEmpty()) p() else p(t(s))
    return if (attrs == null) obj("type" to str(kind), "content" to arr(listOf(para))) else obj("type" to str(kind), "attrs" to attrs, "content" to arr(listOf(para)))
}
private fun bullets(vararg items: String) = obj("type" to str("bulletList"), "content" to arr(items.map { item("listItem", it) }))
private fun numbered(vararg items: String) = obj("type" to str("orderedList"), "content" to arr(items.map { item("listItem", it) }))
private fun checklist(vararg items: String) = obj("type" to str("taskList"), "content" to arr(items.map { item("taskItem", it, obj("checked" to "false")) }))
private fun callout(emoji: String, vararg c: String) = obj("type" to str("callout"), "attrs" to obj("emoji" to str(emoji)), "content" to arr(c.toList()))
private fun table(rows: List<List<String>>) = obj("type" to str("table"), "content" to arr(rows.mapIndexed { i, r ->
    obj("type" to str("tableRow"), "content" to arr(r.map { c -> obj("type" to str(if (i == 0) "tableHeader" else "tableCell"), "content" to arr(listOf(if (c.isEmpty()) p() else p(t(c))))) }))
}))
private fun toggle(summary: String, vararg c: String) = obj(
    "type" to str("details"),
    "content" to arr(listOf(obj("type" to str("detailsSummary"), "content" to arr(listOf(t(summary)))), obj("type" to str("detailsContent"), "content" to arr(if (c.isEmpty()) listOf(p()) else c.toList())))),
)
private fun muted(s: String) = p(t(s, "italic"))
private fun box(x: Double, y: Double, w: Double, vararg c: String) = TBox(x, y, w, c.toList())

/** The templates' rules (TemplatePicker.tsx, templates.ts; Apple's `TemplatesModel`). Pure, for the tests. */
object PageTemplates {
    val builtins: List<BuiltinTemplate> = listOf(
        BuiltinTemplate("meeting", "Meeting notes", "Attendees, agenda, notes and action items", "🤝", { _, short -> "Meeting · $short" }) { long ->
            listOf(
                box(0.0, 0.0, 340.0, p(t("Date: ", "bold"), t(long)), h(3, "Attendees"), bullets(""), h(3, "Agenda"), numbered("")),
                box(380.0, 0.0, 460.0, h(3, "Notes"), p(), h(3, "Decisions"), bullets("")),
                box(0.0, 360.0, 840.0, h(3, "Action items"), callout("✅", p(t("Type "), t("/task", "code"), t(" for a task. Action items land on everyone’s dashboard."))), p()),
            )
        },
        BuiltinTemplate("project", "Project", "Goal, scope, milestones and open questions", "🎯", { _, _ -> "New project" }) { _ ->
            listOf(
                box(0.0, 0.0, 840.0, callout("🎯", p(t("Goal: ", "bold"), t("what does success look like?"))), muted("Why are we doing this, and for whom?")),
                box(0.0, 180.0, 400.0, h(3, "Scope"), table(listOf(listOf("In scope", "Out of scope"), listOf("", "")))),
                box(440.0, 180.0, 400.0, h(3, "Milestones"), table(listOf(listOf("Milestone", "Target date"), listOf("", ""), listOf("", "")))),
                box(0.0, 480.0, 400.0, h(3, "Tasks"), muted("Type /task to add a task: “Draft spec friday p2 @sam”."), p()),
                box(440.0, 480.0, 400.0, h(3, "Open questions"), bullets(""), h(3, "Links"), bullets("")),
            )
        },
        BuiltinTemplate("journal", "Daily journal", "Focus, notes and a short review", "📓", { long, _ -> long }) { _ ->
            listOf(
                box(0.0, 0.0, 320.0, h(3, "Top 3 today"), checklist("", "", "")),
                box(360.0, 0.0, 480.0, h(3, "Notes"), p()),
                box(0.0, 240.0, 320.0, h(3, "Grateful for"), bullets("")),
                box(0.0, 440.0, 320.0, toggle("End-of-day review", p(t("What went well? What would I change?", "italic")))),
            )
        },
    )

    fun builtin(id: String): BuiltinTemplate? = builtins.firstOrNull { it.id == id }

    /** The picker shows on a live page with no boxes and nothing in its default text (a new page). */
    fun pageIsEmpty(boxes: List<PageBox>, content: List<BoxContent>): Boolean =
        boxes.isEmpty() && content.all { c -> c.nodes.isEmpty() || isBlank(c.nodes) }

    /** Where a saved template is offered for [sectionId]: "section" (tied to it, or to a parent that covers subsections), "everywhere", or null. */
    fun offer(t: TemplateInfo, sectionId: String?, sections: List<Section>): String? {
        if (!t.scoped) return "everywhere"
        var current = sectionId ?: return null
        var first = true
        while (true) {
            val s = sections.firstOrNull { it.id == current } ?: return null
            val scope = t.sections.firstOrNull { it.sectionId == s.id }
            if (scope != null && (first || scope.includeSubsections)) return "section"
            current = s.parentId ?: return null
            first = false
        }
    }

    /** `{date}` and `{time}` in a saved template's title, filled in (any case). */
    fun filled(s: String, date: String, time: String): String =
        s.replace(Regex("\\{date\\}", RegexOption.IGNORE_CASE), Regex.escapeReplacement(date))
            .replace(Regex("\\{time\\}", RegexOption.IGNORE_CASE), Regex.escapeReplacement(time))

    /** Now as the templates write it: the long date ("Tuesday, November 24, 2026"), the short one, and the time. */
    fun now(at: Date = Date()): Triple<String, String, String> = Triple(
        DateFormat.getDateInstance(DateFormat.FULL).format(at),
        DateFormat.getDateInstance(DateFormat.MEDIUM).format(at),
        DateFormat.getTimeInstance(DateFormat.SHORT).format(at),
    )
}

/** The workspace's saved templates, loaded when an empty page shows the picker ([ShellActions.loadTemplates]). Compose state. */
object SavedTemplates {
    var workspaceId: String? = null
        private set
    var list by mutableStateOf<List<TemplateInfo>>(emptyList())
        private set

    fun put(ws: String, templates: List<TemplateInfo>) {
        workspaceId = ws
        list = templates
    }
}

/**
 * "Start with a template, or just type" (TemplatePicker.tsx; LOOK.md 4.5.2): under the empty page, the built-ins (Meeting notes,
 * Project, Daily journal), then the workspace's saved templates offered here ("Templates for this section" first). Cards: padding
 * 8 12, 1 dp border, radius 8, emoji 18 + name 14 `--text-2`.
 */
@Composable
fun TemplatePicker(workspaceId: String?, sectionId: String?, sections: List<Section>, p: Palette, actions: ShellActions, modifier: Modifier = Modifier) {
    LaunchedEffect(workspaceId) { if (workspaceId != null) actions.loadTemplates() }
    val saved = SavedTemplates.list.takeIf { SavedTemplates.workspaceId == workspaceId }.orEmpty()
    val forSection = saved.filter { PageTemplates.offer(it, sectionId, sections) == "section" }
    val others = saved.filter { PageTemplates.offer(it, sectionId, sections) == "everywhere" }
    Column(modifier.testTag("template-picker"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        WText("Start with a template, or just type", 13f, p.textMuted)
        if (forSection.isNotEmpty()) {
            WText("Templates for this section", 12.5f, p.textMuted, weight = 500)
            CardRow(forSection.map { Triple(it.id, it.icon ?: "📋", it.name) }, p) { id -> actions.useTemplate(id) }
            WText("Other templates", 12.5f, p.textMuted, weight = 500)
        }
        CardRow(PageTemplates.builtins.map { Triple(it.id, it.icon, it.name) }, p) { id -> actions.useBuiltinTemplate(id) }
        if (others.isNotEmpty()) {
            if (forSection.isEmpty()) WText("Your templates", 12.5f, p.textMuted, weight = 500)
            CardRow(others.map { Triple(it.id, it.icon ?: "📋", it.name) }, p) { id -> actions.useTemplate(id) }
        }
    }
}

@Composable
private fun CardRow(cards: List<Triple<String, String, String>>, p: Palette, onPick: (String) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for ((id, icon, name) in cards) {
            Row(
                Modifier
                    .height(40.dp)
                    .background(p.bgElevated, RoundedCornerShape(8.dp))
                    .border(1.dp, p.border, RoundedCornerShape(8.dp))
                    .tappable { onPick(id) }
                    .padding(horizontal = 12.dp)
                    .testTag("template-$id"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(icon, fontSize = 18.sp, lineHeight = 22.sp, maxLines = 1, softWrap = false)
                WText(name, 14f, p.text2)
            }
        }
    }
}
