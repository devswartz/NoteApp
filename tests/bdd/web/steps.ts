// The web BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// Empty in phase 1, so every scenario reports pending ("step "app.signed_in_sample" is not implemented on web").
// The web driver on main (phase 2) fills it, starting with app.signed_in_sample (POST /api/__test/bdd-fixture + signInContext).
import type { World } from './runtime';

export type StepFn = (world: World, ...args: string[]) => Promise<void> | void;

export const steps: Record<string, StepFn> = {};
