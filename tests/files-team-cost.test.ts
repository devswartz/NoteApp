// The same measurements as tests/files-collection-cost.test.ts (tests/helpers/cost.ts says what is measured and
// how), on a small example database: 1,000 pages (50 of them without a document), 2,000 versions, 1,000 tasks and
// 200 flow history entries; few documents, but larger ones: versions of about 10 KB on average, one page of 500 KB
// and one version of 5 MB. A fifth of it is in the workspace that is deleted.
// Nothing is checked against the clock.
import { costTest } from './helpers/cost.ts';

costTest({
  name: 'team',
  rest: { pages: 800, emptyPages: 40, versions: 1600, tasks: 800, pageMean: 5000, versionMean: 10_000, revisions: 200, largePage: 500_000, largeVersion: 5_000_000 },
  victim: { pages: 200, emptyPages: 10, versions: 400, tasks: 200, pageMean: 5000, versionMean: 10_000 },
});
