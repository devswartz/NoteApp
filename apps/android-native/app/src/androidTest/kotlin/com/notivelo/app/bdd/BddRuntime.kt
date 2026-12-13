// BDD runtime for Android (docs/testing/bdd.md, section 9). The generated tests (package com.notivelo.app.bdd.gen, made by
// scripts/bdd/gen.mjs --platform android into app/build/generated/bdd/androidTest/kotlin, never committed) call
// BddRuntime.run once per scenario with its steps as data.
//
//   1. skip set ("pending: …" / "known-gap: …") -> assumption failure with that message (reported as skipped);
//   2. a step id missing from Steps.registry -> skipped "pending: step "<id>" is not implemented on android";
//   3. attempt 1 with a fresh BddWorld; on failure the driver's screenshot <feature>--<scenario>--1.png, then attempt 2;
//   4. attempt 2 passes -> passed, "android\t<Feature> › <Scenario>" appended to <bdd out>/android/flaky.txt;
//      attempt 2 fails -> the test fails with attempt 2's error;
//   5. the failure names the step: step 4 "<text>" (<id>): <error>.
//
// The generated-sources srcDir and the fixtures (androidTest assets) are added in app/build.gradle.kts. The world (BddWorld.kt)
// launches the debug app with source=bdd and a fresh bdd_session per attempt.
package com.notivelo.app.bdd

import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import org.junit.Assume
import org.junit.runner.Description
import org.junit.runners.model.Statement

data class BddFeature(val key: String, val name: String)

/** One scenario step: the vocabulary id, the step text (for messages) and its arguments. */
data class BddStep(val id: String, val text: String, val args: List<String> = emptyList())

class BddStepFailure(message: String, cause: Throwable? = null) : AssertionError(message, cause)

object BddRuntime {
    const val PLATFORM = "android"

    /**
     * <bdd out>/android on the device: the instrumentation argument `bddOut` if given, else the app's external files dir
     * (bdd-out/android), which the CI job pulls with adb.
     */
    val outDir: File
        get() {
            val args = InstrumentationRegistry.getArguments()
            val base = args.getString("bddOut")?.takeIf { it.isNotEmpty() }?.let { File(it) }
                ?: File(
                    InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null)
                        ?: InstrumentationRegistry.getInstrumentation().targetContext.filesDir,
                    "bdd-out",
                )
            return File(base, PLATFORM)
        }

    /** The skip message for a scenario before anything is launched, or null to run it. */
    fun skipReason(skip: String?, steps: List<BddStep>): String? {
        if (skip != null) return skip
        val missing = steps.firstOrNull { it.id !in Steps.registry } ?: return null
        return "pending: step \"${missing.id}\" is not implemented on $PLATFORM"
    }

    fun run(feature: BddFeature, scenario: String, skip: String?, steps: List<BddStep>) {
        val reason = skipReason(skip, steps)
        if (reason != null) {
            // The instrumentation runner's JUnit XML has no skip message: summary.mjs reads it from here.
            append("skips.tsv", "${feature.name} › $scenario\t$reason")
            Assume.assumeTrue(reason, false)
            return
        }
        val first = attempt(feature, scenario, steps, 1) ?: return
        val second = attempt(feature, scenario, steps, 2)
        if (second == null) {
            android.util.Log.w("BddRuntime", "flaky: ${feature.name} › $scenario; attempt 1: ${first.message}")
            append("flaky.txt", "$PLATFORM\t${feature.name} › $scenario")
            return
        }
        throw BddStepFailure("${second.message}\n(attempt 1: ${first.message})", second.cause)
    }

    /** Runs the steps once with a fresh world; null on success, else the failure. */
    private fun attempt(feature: BddFeature, scenario: String, steps: List<BddStep>, number: Int): BddStepFailure? {
        val world = BddWorld(feature, scenario, number)
        // The generated tests have no rules: each attempt runs inside its own Compose test rule (createEmptyComposeRule), which
        // finds the activity the first step launches.
        val rule = createEmptyComposeRule()
        world.compose = rule
        var result: BddStepFailure? = null
        rule.apply(object : Statement() {
            override fun evaluate() {
                result = runSteps(world, feature, scenario, steps, number)
            }
        }, Description.createTestDescription("bdd.${feature.key}", safe(scenario))).evaluate()
        return result
    }

    private fun runSteps(world: BddWorld, feature: BddFeature, scenario: String, steps: List<BddStep>, number: Int): BddStepFailure? {
        try {
            steps.forEachIndexed { i, step ->
                val body = Steps.registry[step.id]
                    ?: return BddStepFailure("step ${i + 1} \"${step.text}\" (${step.id}): not implemented")
                try {
                    body(world, step.args)
                } catch (e: Throwable) {
                    shot(world, "${safe(feature.key)}--${safe(scenario)}--$number.png")
                    return BddStepFailure("step ${i + 1} \"${step.text}\" (${step.id}): ${e.message ?: e}", e)
                }
            }
            return null
        } finally {
            runCatching { world.close?.invoke() }
        }
    }

    private fun shot(world: BddWorld, name: String) {
        val take = world.screenshot ?: return
        runCatching {
            val dir = File(outDir, "shots").apply { mkdirs() }
            take(File(dir, name))
        }
    }

    private fun append(file: String, line: String) {
        runCatching {
            val dir = outDir.apply { mkdirs() }
            File(dir, file).appendText(line + "\n")
        }
    }

    /** File-name-safe text: letters, digits and '-' only. */
    fun safe(s: String): String =
        s.lowercase().map { if (it in 'a'..'z' || it in '0'..'9') it else '-' }.joinToString("").trim('-')
}
