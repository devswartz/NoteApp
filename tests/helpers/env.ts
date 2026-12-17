// Test environment for the server's configuration. The server reads DB_FILE, DATA_DIR and the rest when its modules are
// first loaded (server/config.ts), and some modules open the database then. Import this module before any server module:
// tests/helpers/app.ts does, and so must a test file that imports server modules without the helper (e.g.
// tests/x-prefix.test.ts imports server/app.ts).
//
// Without it such a file opened the default data/noteapp.db, shared by every test process running at once: mcp.test.ts
// failed with "database is locked" (and met users from earlier runs), and running the suite left a data/ folder behind.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DATA_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'noteapp-test-'));
process.on('exit', () => fs.rmSync(DATA_TMP, { recursive: true, force: true }));
process.env.DB_FILE ??= ':memory:';
process.env.DATA_DIR ??= DATA_TMP;
process.env.JWT_SECRET ??= 'test-secret';
process.env.SIGNUP_MODE ??= 'open'; // most tests create users freely; tests/signup.test.ts covers invite mode
