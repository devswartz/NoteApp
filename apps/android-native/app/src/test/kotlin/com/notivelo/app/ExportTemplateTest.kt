package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.pages.TreeRules
import com.notivelo.core.DefaultTemplateChoice
import com.notivelo.core.SectionDefaultTemplate
import com.notivelo.core.Task
import com.notivelo.core.TaskLineInput
import com.notivelo.core.TemplateInfo
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class ExportBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var fail: BackendError? = null
    var own: List<SectionDefaultTemplate> = emptyList()
    var lastTasks: Map<String, TaskLineInput> = emptyMap()

    private fun check(call: String) {
        calls += call
        fail?.let { throw it }
    }

    override fun pageMarkdown(pageId: String, title: String, tasks: Map<String, TaskLineInput>): String {
        check("markdown:$pageId")
        lastTasks = tasks
        return "# $title\n\nBody"
    }

    override fun saveTemplate(pageId: String, name: String, contentJson: String): TemplateInfo {
        check("save:$pageId:$name:$contentJson")
        throw BackendError.Other("saved")
    }

    override fun templates(workspaceId: String): List<TemplateInfo> = emptyList()

    override fun sectionDefaultTemplates(workspaceId: String): List<SectionDefaultTemplate> = own

    override fun setSectionDefaultTemplate(sectionId: String, choice: DefaultTemplateChoice) {
        val what = when (choice) {
            is DefaultTemplateChoice.Inherit -> "Inherit"
            is DefaultTemplateChoice.NoDefault -> "NoDefault"
            is DefaultTemplateChoice.Template -> "Template:" + choice.id
        }
        check("default:$sectionId:$what")
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ExportTemplateTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: ExportBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = ExportBackend()
        backend.base.trees = mapOf("w1" to Tree(listOf(notebook("n1")), listOf(section("s1", "n1")), listOf(page("p1", "s1", "Q4 / plan: draft?"))))
        backend.base.tasks = listOf(
            aTask("t1", "On the page", "p1", "2026-12-05"),
            aTask("t2", "Elsewhere", "p9", null),
        )
    }

    private fun aTask(id: String, title: String, page: String, due: String?) = Task(
        id = id, workspaceId = "w1", title = title, description = "", done = false, priority = 4.toUByte(),
        dueDate = due, dueTime = null, assigneeId = null, pageId = page, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
    )

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun anExportFileNameLosesTheCharactersFilesCannotHave() {
        assertEquals("Q4 _ plan_ draft_.md", TreeRules.fileName("Q4 / plan: draft?", "md"))
        assertEquals("Untitled.md", TreeRules.fileName("   ", "md"))
        assertEquals(83, TreeRules.fileName("x".repeat(200), "md").length)
    }

    @Test
    fun onlyTheTasksOnThePageAreShown() {
        val lines = TreeRules.taskLines(backend.base.tasks, "p1")
        assertEquals(setOf("t1"), lines.keys)
        val shown = lines["t1"] as TaskLineInput.Shown
        assertEquals("On the page", shown.title)
        assertEquals("2026-12-05", shown.due)
    }

    @Test
    fun exportingAsksTheCoreAndKeepsTheFileUntilItIsShared() {
        val m = model()
        m.pages.exportMarkdown("p1")
        val e = m.state.value.pages.export!!
        assertEquals("Q4 _ plan_ draft_.md", e.name)
        assertEquals("# Q4 / plan: draft?\n\nBody", e.text)
        assertEquals(setOf("t1"), backend.lastTasks.keys)
        m.pages.clearExport()
        assertNull(m.state.value.pages.export)
    }

    @Test
    fun aFailedExportSaysWhy() {
        val m = model()
        backend.fail = BackendError.Offline("down")
        m.pages.exportMarkdown("p1")
        assertEquals("Can't reach the server. Check your connection.", m.state.value.notice)
        assertNull(m.state.value.pages.export)
    }

    @Test
    fun theDefaultTemplateDialogReadsTheSectionsChoice() {
        val m = model()
        m.pages.loadDefaults("s1")
        assertTrue(m.state.value.pages.defaults.loaded)
        assertEquals("inherit", m.state.value.pages.defaults.choice)
        backend.own = listOf(SectionDefaultTemplate("s1", null, true))
        m.pages.loadDefaults("s1")
        assertEquals("none", m.state.value.pages.defaults.choice)
        backend.own = listOf(SectionDefaultTemplate("s1", "tpl9", false))
        m.pages.loadDefaults("s1")
        assertEquals("tpl9", m.state.value.pages.defaults.choice)
    }

    @Test
    fun choosingADefaultTemplateSendsTheRightChoice() {
        val m = model()
        m.pages.open(TreeDialog.DefaultTemplate("s1"))
        m.pages.setDefaultTemplate("s1", "none")
        assertEquals("default:s1:NoDefault", backend.calls.last())
        m.pages.setDefaultTemplate("s1", "inherit")
        assertEquals("default:s1:Inherit", backend.calls.last())
        m.pages.setDefaultTemplate("s1", "tpl9")
        assertEquals("default:s1:Template:tpl9", backend.calls.last())
        assertEquals("Default template set", m.state.value.notice)
        assertNull(m.state.value.pages.dialog)
    }
}
