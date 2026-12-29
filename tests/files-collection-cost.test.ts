// The growth case: what the search for uses of a file, the collection of kept files, Delete forever, a workspace
// deletion and the "decide again" job cost when a database has many pages (tests/helpers/cost.ts says what is
// measured and how). COST_PAGES pages per workspace, each with three versions, in documents of varied size (pages
// about 5 KB on average, versions about 8 KB, from a tenth to 3.5 times that), plus one page of 430 KB and one version
// of 4.6 MB. The default (300) keeps the normal test run short and still checks every result; for the numbers quoted
// in docs/design/delete-forever-files.md run it at full size:
//   COST_PAGES=5000 node --import tsx --test tests/files-collection-cost.test.ts
// The numbers are printed as "COST ..." lines. No step is checked against the clock, so the test cannot fail for
// being slow: it is not a benchmark gate.
import { costTest } from './helpers/cost.ts';

// TEMPORARY for one measurement run in CI (which cannot set the variable): full size by default. Goes back to 300.
const PAGES = Number(process.env.COST_PAGES) || 5000;
const fill = { pages: PAGES, emptyPages: Math.round(PAGES / 20), versions: PAGES * 3, tasks: Math.round(PAGES / 5), pageMean: 5000, versionMean: 8000 };

costTest(
  { name: `growth-${PAGES}`, rest: { ...fill, revisions: PAGES >= 1000 ? 300 : 20, largePage: 430_000, largeVersion: 4_600_000 }, victim: fill },
  { timeoutMs: PAGES > 1000 ? 3_600_000 : 900_000 },
);
