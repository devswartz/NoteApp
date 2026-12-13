// BDD runtime for the web (docs/testing/bdd.md, sections 8 and 9). The generated specs (tests/bdd/web/.gen/*.spec.ts,
// made by scripts/bdd/gen.mjs --platform web, never committed) call scenario() once per scenario with its steps as data.
//
//   1. skip set ("pending: …" / "known-gap: …") -> a skipped test with that message;
//   2. a step id missing from the registry (steps.ts) -> skipped "pending: step "<id>" is not implemented on web".
//      Both are decided when the spec is loaded, so a skipped scenario never creates a browser context or a fixture;
//   3. otherwise the steps run in order (each one a test.step); Playwright's own retries: 1 is the second attempt,
//      and a pass on the retry is appended to $BDD_OUT/web/flaky.txt;
//   4. the failure names the step: step 4 "<text>" (<id>): <error>.
//
// Phase 1 keeps this minimal and the registry empty. The web driver (world, fixture, steps) lives on main (phase 2).
import fs from 'node:fs';
import path from 'node:path';
import { test, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { steps as registry } from './steps';

export const PLATFORM = 'web';

/** [step id, step text, ...args] as emitted by gen.mjs. */
export type BddStep = [id: string, text: string, ...args: string[]];

export interface BddFeature {
  key: string;
  name: string;
}

export interface BddScenario {
  name: string;
  tags: string[];
  skip: string | null;
  steps: BddStep[];
}

/** Per-scenario state handed to every step. The driver on main extends it (user, noted values …). */
export interface World {
  page: Page;
  context: BrowserContext;
  testInfo: TestInfo;
  feature: BddFeature;
  scenario: string;
  noted: Record<string, unknown>;
}

export const outDir = () => path.join(process.env.BDD_OUT || 'bdd-out', PLATFORM);

/** The skip message for a scenario before anything is launched, or null to run it. */
export function skipReason(skip: string | null, steps: BddStep[]): string | null {
  if (skip) return skip;
  const missing = steps.find(([id]) => !(id in registry));
  return missing ? `pending: step "${missing[0]}" is not implemented on ${PLATFORM}` : null;
}

export function scenario(feature: BddFeature, sc: BddScenario): void {
  const tag = ['@bdd', ...sc.tags];
  const reason = skipReason(sc.skip, sc.steps);
  if (reason) {
    test(sc.name, { tag, annotation: { type: 'skip', description: reason } }, () => {
      // Also on stdout, so the reason is in the JUnit <system-out> whatever the reporter does with skip annotations.
      console.log(reason);
      fs.mkdirSync(outDir(), { recursive: true });
      fs.appendFileSync(path.join(outDir(), 'skips.tsv'), `${feature.name} › ${sc.name}\t${reason}\n`);
      test.skip(true, reason);
    });
    return;
  }
  test(sc.name, { tag }, async ({ page, context }, testInfo) => {
    const world: World = { page, context, testInfo, feature, scenario: sc.name, noted: {} };
    for (const [i, [id, text, ...args]] of sc.steps.entries()) {
      try {
        await test.step(text, async () => {
          await registry[id](world, ...args);
        });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`step ${i + 1} "${text}" (${id}): ${msg}`, { cause: e });
      }
    }
    if (testInfo.retry > 0) {
      fs.mkdirSync(outDir(), { recursive: true });
      fs.appendFileSync(path.join(outDir(), 'flaky.txt'), `${PLATFORM}\t${feature.name} › ${sc.name}\n`);
    }
  });
}
