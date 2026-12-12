// The Android BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Empty in phase 1, so every scenario reports pending ("step "app.signed_in_sample" is not implemented on android").
// The Android driver (phase 2) fills it, starting with app.signed_in_sample (ActivityScenario with source=bdd).
package com.notivelo.app.bdd

object Steps {
    val registry: Map<String, (BddWorld, List<String>) -> Unit> = mapOf()
}
