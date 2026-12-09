// Plain-node entry point for the cutover tool (the image runs it without tsx on the command line):
//   node scripts/pg-cutover/cutover.mjs <command> [options]      (see cutover.ts for the commands)
import { register } from 'tsx/esm/api';

register();
await import('./cutover.ts');
