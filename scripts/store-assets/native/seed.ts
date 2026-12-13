// The demo database for the native store screenshots (.github/workflows/store-screenshots.yml): the staging demo seed
// (server/demo.ts, SEED_DEMO) plus the store extras (../seed-extra.ts: "Studio Team", the "Café Website" notebook, Alex,
// Jordan and Priya). Made-up people and content only. Run with the server stopped, on an empty DATA_DIR:
//   DATA_DIR=<dir> DEMO_PASSWORD=<pw> node --import tsx scripts/store-assets/native/seed.ts
import { runDataMigrations } from '../../../server/dataMigrations.ts';
import { seedDemoIfEmpty } from '../../../server/demo.ts';

if (!process.env.DATA_DIR) throw new Error('set DATA_DIR (an empty folder)');
if (!process.env.DEMO_PASSWORD) throw new Error('set DEMO_PASSWORD (a throwaway one: the server only runs on the CI runner)');
runDataMigrations();
if (!seedDemoIfEmpty()) throw new Error('DATA_DIR is not empty');
await import('../seed-extra.ts');
