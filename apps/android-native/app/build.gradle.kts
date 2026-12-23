plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.paparazzi)
}

android {
    namespace = "com.notivelo.app"
    compileSdk = 35

    defaultConfig {
        // The id the native app ships under (the Capacitor app in apps/mobile keeps com.notivelo.app).
        applicationId = "com.notivelo.app.native"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        // arm64 devices and the x86_64 emulator; the core is built for these (CI: NV_ABIS).
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }

    buildTypes {
        debug { applicationIdSuffix = ".debug" }
        release { isMinifyEnabled = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
    testOptions { unitTests { isIncludeAndroidResources = true } }
    packaging { resources.excludes += listOf("/META-INF/{AL2.0,LGPL2.1}", "/META-INF/LICENSE*", "/META-INF/NOTICE*") }
    sourceSets {
        // BDD (docs/testing/bdd.md, sections 8 and 9): the generated scenario tests (node scripts/bdd/gen.mjs --platform android
        // --out app/build/generated/bdd/androidTest/kotlin; never committed) and the sample data the driver loads
        // (features/fixtures: sample-data.json, sample.png, Quarterly report.pdf), both in the test APK only.
        getByName("androidTest") {
            java.srcDir(layout.buildDirectory.dir("generated/bdd/androidTest/kotlin"))
            assets.srcDir("../../../features/fixtures")
        }
        // The task-view cases every app shares (tests/contracts/README.md), read by TaskViewContractTest.
        getByName("test") { resources.srcDir("../../../tests/contracts") }
    }
}

// The screenshot tests (package look) only run with -Pshots (CI: recordPaparazziDebug): without goldens a verify run would fail.
tasks.withType<Test>().configureEach {
    if (!project.hasProperty("shots")) exclude("**/look/**")
}

// Third-party notices (scripts/notices.mjs --gradle): every external module on the release runtime classpath, the app's
// and the core module's (:NotiveloCore itself is skipped, its dependencies are not), one line each:
// group<TAB>artifact<TAB>version<TAB>absolute path of its .pom (empty when it couldn't be resolved). Sorted.
// CI: ./gradlew :app:listRuntimeDependencies, then node scripts/notices.mjs --rust --gradle app/build/notices/runtime-deps.tsv ...
tasks.register("listRuntimeDependencies") {
    group = "help"
    description = "Writes build/notices/runtime-deps.tsv: the release runtime dependencies and their POMs, for the third-party notices."
    val out = layout.buildDirectory.file("notices/runtime-deps.tsv")
    outputs.file(out)
    outputs.upToDateWhen { false }
    notCompatibleWithConfigurationCache("Resolves the release runtime classpath and its POMs when it runs.")
    doLast {
        val classpath = project.configurations.getByName("releaseRuntimeClasspath")
        val ids = classpath.incoming.resolutionResult.allComponents
            .map { it.id }
            .filterIsInstance<org.gradle.api.artifacts.component.ModuleComponentIdentifier>()
            .distinctBy { "${it.group}:${it.module}:${it.version}" }
        val result = project.dependencies.createArtifactResolutionQuery()
            .forComponents(ids)
            .withArtifacts(org.gradle.maven.MavenModule::class.java, org.gradle.maven.MavenPomArtifact::class.java)
            .execute()
        val poms = mutableMapOf<String, String>()
        for (component in result.resolvedComponents) {
            val id = component.id as? org.gradle.api.artifacts.component.ModuleComponentIdentifier ?: continue
            val pom = component.getArtifacts(org.gradle.maven.MavenPomArtifact::class.java)
                .filterIsInstance<org.gradle.api.artifacts.result.ResolvedArtifactResult>()
                .firstOrNull()?.file?.absolutePath ?: ""
            poms["${id.group}:${id.module}:${id.version}"] = pom
        }
        val lines = ids
            .map { id -> listOf(id.group, id.module, id.version, poms["${id.group}:${id.module}:${id.version}"] ?: "").joinToString("\t") }
            .sorted()
        val file = out.get().asFile
        file.parentFile.mkdirs()
        file.writeText(lines.joinToString("\n", postfix = "\n"))
        logger.lifecycle("Wrote ${lines.size} runtime dependencies to $file")
    }
}

dependencies {
    implementation(project(":NotiveloCore"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.security.crypto)
    implementation(libs.androidx.fragment)
    implementation(libs.androidx.biometric)
    implementation(libs.coroutines.android)

    testImplementation(libs.junit)
    testImplementation("org.json:json:20240303")
    testImplementation(libs.coroutines.test)

    // Emulator UI tests (src/androidTest): the offline source (`--es source offline`) with the real core engine.
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.uiautomator)
    androidTestImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}
