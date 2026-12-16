// summary.mjs (classification, table, exit code), junit.mjs, pending-junit.mjs and xcresult-junit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { expandPlatforms, summarize } from '../../scripts/bdd/summary.mjs';
import { readJunit, writeJunit } from '../../scripts/bdd/junit.mjs';
import { pendingJunit } from '../../scripts/bdd/pending-junit.mjs';
import { convert } from '../../scripts/bdd/xcresult-junit.mjs';
import { FEATURES, tempDir } from './helpers.mjs';

const put = (dir, rel, text) => {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};

// Playwright's JUnit: <skipped/> without a message, the reason on stdout (runtime.ts logs it).
const WEB = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites id="" name="" tests="4" failures="1" skipped="2" errors="0" time="12.5">
<testsuite name="tasks.spec.ts" timestamp="x" hostname="bdd-web" tests="4" failures="1" skipped="2" time="12.5" errors="0">
<testcase name="Tasks on a page › Ticking a task does not scroll the page" classname="tasks.spec.ts" time="3.1">
<failure message="tasks.spec.ts:10:3 Ticking" type="FAILURE"><![CDATA[Error: step 6 "the page scroll position is unchanged" (page.scroll_unchanged): moved 212 px
    at runtime.ts:70]]></failure>
</testcase>
<testcase name="Tasks on a page › Ticking a task lowers the page Tasks badge" classname="tasks.spec.ts" time="2.0">
</testcase>
<testcase name="Tasks on a page › One click on a task&apos;s text puts the caret there" classname="tasks.spec.ts" time="0">
<skipped/>
<system-out><![CDATA[pending: step "app.signed_in_sample" is not implemented on web
]]></system-out>
</testcase>
<testcase name="Ribbon buttons on the wide layout › The Image button inserts a picture when no box is being edited" classname="ribbon.spec.ts" time="0">
<skipped/>
</testcase>
</testsuite>
</testsuites>`;

// JunitXml.TestLogger style: skipped with the message as an attribute or text.
const WINDOWS = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
  <testsuite name="Notivelo.Windows.UiTests.dll" tests="3" skipped="2" failures="0" errors="0" time="61.2">
    <testcase classname="Notivelo.Windows.UiTests.Bdd.Generated.Bdd_Tasks" name="Tasks on a page › Ticking a task lowers the page Tasks badge" time="30.1" />
    <testcase classname="Notivelo.Windows.UiTests.Bdd.Generated.Bdd_LockedPages" name="Locked pages › A locked page opens on its lock screen" time="0">
      <skipped message="known-gap: Known gap windows: PARITY.md §11 &quot;Row&quot;" />
    </testcase>
    <testcase classname="Notivelo.Windows.UiTests.Bdd.Generated.Bdd_Smoke" name="Smoke: open the app and work with pages › Rename a page from the page list" time="0">
      <skipped>pending: step "page.rename_in_list" is not implemented on windows</skipped>
    </testcase>
  </testsuite>
</testsuites>`;

// Android instrumentation: method names only, skipped without a message -> classified by the features' tags.
const ANDROID = `<?xml version='1.0' encoding='UTF-8' ?>
<testsuite name="com.notivelo.app.bdd.gen.LockedPagesBdd" tests="2" failures="0" errors="0" skipped="2" time="0.5">
  <testcase name="a_locked_page_opens_on_its_lock_screen" classname="com.notivelo.app.bdd.gen.LockedPagesBdd" time="0.0"><skipped /></testcase>
  <testcase name="an_unlocked_pages_menu_still_has_Duplicate_and_Save_as_template" classname="com.notivelo.app.bdd.gen.LockedPagesBdd" time="0.0"><skipped /></testcase>
</testsuite>`;

test('expandPlatforms: all, apple = mac + ipad, unknown fails', () => {
  assert.deepEqual(expandPlatforms('all'), ['web', 'windows', 'mac', 'ipad', 'android']);
  assert.deepEqual(expandPlatforms('android,apple'), ['mac', 'ipad', 'android']);
  assert.throws(() => expandPlatforms('linux'), /unknown platform/);
});

test('readJunit reads outcomes, messages, CDATA and entities', () => {
  const { cases, time } = readJunit(WEB);
  assert.equal(time, 12.5);
  assert.deepEqual(
    cases.map((c) => c.outcome),
    ['failed', 'passed', 'skipped', 'skipped'],
  );
  assert.equal(cases[2].name, "Tasks on a page › One click on a task's text puts the caret there");
  assert.match(cases[0].message, /^tasks\.spec\.ts/);
  assert.match(cases[2].systemOut, /^pending: step "app\.signed_in_sample"/);
});

test('summary: failed, flaky, pending and known gap per platform; failures make exit 1', () => {
  const out = tempDir();
  put(out, 'web/junit.xml', WEB);
  put(out, 'windows/junit.xml', WINDOWS);
  put(out, 'windows/flaky.txt', 'windows\tTasks on a page › Ticking a task lowers the page Tasks badge\n');
  put(out, 'android/connected/TEST-emu.xml', ANDROID);
  const { markdown, exitCode, results } = summarize(out, {
    platforms: 'web,windows,android',
    featuresDir: FEATURES,
    label: 'release v9.9.9',
    webSha: 'a1b2c3d4e5',
    nativeSha: 'e4f5a6b7c8',
  });
  const [web, windows, android] = results;
  assert.deepEqual([web.passed, web.failed, web.flaky, web.pending, web.knownGap, web.na], [1, 1, 0, 2, 0, 2]);
  assert.deepEqual([windows.passed, windows.failed, windows.flaky, windows.pending, windows.knownGap], [0, 0, 1, 1, 1]);
  // Android: the reporter dropped the messages; the tags say known gap for the first, pending for the second.
  assert.deepEqual([android.pending, android.knownGap, android.na], [1, 1, 16]);
  assert.equal(exitCode, 1);
  assert.match(markdown, /^## BDD: 39 scenarios, release v9\.9\.9 \(web a1b2c3d, native e4f5a6b\)\n/);
  assert.match(markdown, /\| web \| 1 \| 1 \| 0 \| 2 \| 0 \| 2 \| 13s \|/);
  assert.match(markdown, /\| windows \| 0 \| 0 \| 1 \| 1 \| 1 \| 2 \| 1m 01s \|/);
  assert.match(markdown, /### Failed\n- web · Tasks on a page › Ticking a task does not scroll the page — tasks\.spec\.ts/);
  assert.match(markdown, /### Flaky \(passed on retry\)\n- windows · Tasks on a page › Ticking a task lowers the page Tasks badge/);
  assert.match(markdown, /- android · Locked pages › A locked page opens on its lock screen — known gap: Known gap android: PARITY\.md §11/);
  // The web Image scenario has no reason in the XML: its @pending-web description is used.
  assert.match(markdown, /- web · Ribbon buttons on the wide layout › The Image button inserts a picture when no box is being edited — pending: /);
  assert.match(markdown, /- web · 1 scenario\(s\) pending on steps not implemented yet: `app\.signed_in_sample` ×1/);
});

test('summary: everything pending is green (exit 0)', () => {
  const out = tempDir();
  put(out, 'web/junit.xml', WEB.replace(/<failure[\s\S]*?<\/failure>/, '<skipped/>'));
  for (const p of ['mac', 'ipad', 'android', 'windows']) {
    put(out, `${p}/junit.xml`, pendingJunit({ platform: p, reason: 'driver not wired yet', featuresDir: FEATURES }));
  }
  const { exitCode, markdown, results } = summarize(out, { platforms: 'all', featuresDir: FEATURES });
  assert.equal(exitCode, 0, markdown);
  const mac = results.find((r) => r.platform === 'mac');
  assert.deepEqual([mac.passed, mac.failed, mac.pending, mac.knownGap, mac.na], [0, 0, 39, 0, 0]);
  const android = results.find((r) => r.platform === 'android');
  assert.deepEqual([android.pending, android.knownGap, android.na], [21, 2, 16]);
  // A reason shared by many scenarios is one line with the count.
  // (scenarios tagged @pending-mac show their own reason, so the count of the shared one depends on the feature files)
  assert.match(markdown, /- mac · \d+ scenarios — pending: driver not wired yet/);
});

test('summary: a missing platform or setup-failed.txt makes exit 1', () => {
  const out = tempDir();
  put(out, 'windows/junit.xml', WINDOWS);
  let r = summarize(out, { platforms: 'web,windows', featuresDir: FEATURES });
  assert.equal(r.exitCode, 1);
  assert.match(r.markdown, /\| web \| no results \(the job did not finish\) \|/);

  put(out, 'web/junit.xml', WEB.replace(/<failure[\s\S]*?<\/failure>/, ''));
  put(out, 'windows/setup-failed.txt', 'Mac UI automation not authorised\n');
  r = summarize(out, { platforms: 'web,windows', featuresDir: FEATURES });
  assert.equal(r.exitCode, 1);
  assert.match(r.markdown, /\| windows \| setup failed: Mac UI automation not authorised \|/);
});

test('summary: JunitXml.TestLogger drops skip messages; skips.tsv from the runtime fills them in', () => {
  // As produced on windows-latest (run 49040990347): method names, <skipped />, traits as properties.
  const xml = `<testsuites>
  <testsuite name="Notivelo.Windows.UiTests.dll" tests="2" skipped="2" failures="0" errors="0" time="0.031">
    <properties />
    <testcase classname="Notivelo.Windows.UiTests.Bdd.Generated.Bdd_Layout" name="The_sidebar_width_follows_a_drag_and_is_kept_after_a_restart" time="0.0010000">
      <skipped />
      <properties><property name="Category" value="bdd" /><property name="Tag" value="smoke" /></properties>
    </testcase>
    <testcase classname="Notivelo.Windows.UiTests.Bdd.Generated.Bdd_Smoke" name="Rename_a_page_from_the_page_list" time="0.0010000">
      <skipped />
    </testcase>
  </testsuite>
</testsuites>`;
  const out = tempDir();
  put(out, 'windows/junit.xml', xml);
  put(
    out,
    'windows/skips.tsv',
    'Resizing the sidebar and the page list › The sidebar width follows a drag and is kept after a restart\tpending: step "app.signed_in_sample" is not implemented on windows\n' +
      'Smoke: open the app and work with pages › Rename a page from the page list\tknown-gap: Known gap windows: PARITY.md §1 "Row"\n',
  );
  const { results, markdown } = summarize(out, { platforms: 'windows', featuresDir: FEATURES });
  assert.deepEqual([results[0].pending, results[0].knownGap], [1, 1]);
  assert.match(markdown, /- windows · Smoke: open the app and work with pages › Rename a page from the page list — known gap: Known gap windows/);
  assert.match(markdown, /- windows · 1 scenario\(s\) pending on steps not implemented yet: `app\.signed_in_sample` ×1/);
});

test('summary: a failed existing UI suite (ui_suites) counts as a failure', () => {
  const out = tempDir();
  put(out, 'windows/junit.xml', WINDOWS);
  put(out, 'windows/ui-suite-failed.txt', 'FlaUI suite: 2 failed\n');
  const r = summarize(out, { platforms: 'windows', featuresDir: FEATURES });
  assert.equal(r.exitCode, 1);
  assert.match(r.markdown, /- windows · existing UI suite — FlaUI suite: 2 failed/);
});

test('writeJunit output reads back the same', () => {
  const xml = writeJunit([
    {
      name: 'S <1>',
      cases: [
        { classname: 'C', name: 'a "quoted" › name', time: 1.5, outcome: 'passed' },
        { classname: 'C', name: 'b', time: 0, outcome: 'skipped', message: 'pending: x & y' },
        { classname: 'C', name: 'c', time: 2, outcome: 'failed', message: 'step 1 "x" (id): boom' },
      ],
    },
  ]);
  const { cases } = readJunit(xml);
  assert.deepEqual(
    cases.map((c) => [c.name, c.outcome, c.message]),
    [
      ['a "quoted" › name', 'passed', ''],
      ['b', 'skipped', 'pending: x & y'],
      ['c', 'failed', 'step 1 "x" (id): boom'],
    ],
  );
});

test('xcresult-junit: test-results JSON -> one suite per class, skip and failure messages kept', () => {
  const json = {
    testNodes: [
      {
        nodeType: 'Test Plan',
        name: 'NotiveloMacBdd',
        children: [
          {
            nodeType: 'Unit test bundle',
            name: 'NotiveloMacBddTests',
            children: [
              {
                nodeType: 'Test Suite',
                name: 'Bdd_Tasks',
                children: [
                  { nodeType: 'Test Case', name: 'test_Ticking_a_task_lowers_the_page_Tasks_badge()', result: 'Passed', durationInSeconds: 12.25 },
                  {
                    nodeType: 'Test Case',
                    name: 'test_One_click_on_a_tasks_text_puts_the_caret_there()',
                    result: 'Skipped',
                    duration: '0.01s',
                    children: [{ nodeType: 'Failure Message', name: 'Bdd_Tasks.swift:12: Test skipped - pending: step "app.signed_in_sample" is not implemented on mac' }],
                  },
                  {
                    nodeType: 'Test Case',
                    name: 'test_Ticking_a_task_does_not_scroll_the_page()',
                    result: 'Failed',
                    duration: '3s',
                    children: [{ nodeType: 'Failure Message', name: 'BddRuntime.swift:90: step 6 "the page scroll position is unchanged" (page.scroll_unchanged): moved' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  const suites = convert(json);
  assert.equal(suites.length, 1);
  assert.equal(suites[0].name, 'Bdd_Tasks');
  const [pass, skip, fail] = suites[0].cases;
  assert.deepEqual([pass.outcome, pass.time], ['passed', 12.25]);
  assert.deepEqual([skip.outcome, skip.message], ['skipped', 'pending: step "app.signed_in_sample" is not implemented on mac']);
  assert.equal(fail.outcome, 'failed');
  assert.match(fail.message, /step 6 "the page scroll position is unchanged"/);

  // Through the summary: matched to the scenarios by class + method name.
  const out = tempDir();
  put(out, 'mac/junit.xml', writeJunit(suites));
  const { results } = summarize(out, { platforms: 'mac', featuresDir: FEATURES });
  assert.deepEqual([results[0].passed, results[0].failed, results[0].pending], [1, 1, 1]);
  assert.equal(results[0].failures[0].name, 'Tasks on a page › Ticking a task does not scroll the page');
});
