// The same measurements as tests/files-collection-cost.test.ts (tests/helpers/cost.ts says what is measured and
// how), on a database shaped like a small team's after some years: about 1,000 pages (some without a document),
// 1,400 versions, 1,000 tasks, 300 flow history entries; few documents, but larger ones: versions of about 8.5 KB on
// average, one page of 430 KB and one version of 4.6 MB. A fifth of it is in the workspace that is deleted.
// Nothing is checked against the clock.
import { costTest } from './helpers/cost.ts';

costTest({
  name: 'team',
  rest: { pages: 780, emptyPages: 48, versions: 1115, tasks: 800, pageMean: 4800, versionMean: 8500, revisions: 300, largePage: 430_000, largeVersion: 4_600_000 },
  victim: { pages: 195, emptyPages: 12, versions: 279, tasks: 190, pageMean: 4800, versionMean: 8500 },
});
