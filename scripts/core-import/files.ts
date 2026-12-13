// File helpers for the N1 import tool (docs/design/core-org-import.md). Every file it writes may hold data about
// real people (the plan holds invitation emails), so: mode 0600, never overwrite by accident, never print contents.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Write JSON with mode 0600. Refuses to replace an existing file unless `force`. */
export function writePrivateJson(file: string, value: unknown, force = false): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, force ? 'w' : 'wx', 0o600);
  try {
    fs.writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows: no POSIX modes (tests only).
  }
}

export function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** A filesystem-safe UTC timestamp: 20261212T101500Z. */
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** The first line of a secret file, trimmed. The value is never logged; errors name the file only. */
export function readSecretFile(file: string, what: string): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`cannot read the ${what} file ${file} (${(err as NodeJS.ErrnoException).code ?? 'error'})`);
  }
  const v = text.split(/\r?\n/)[0].trim();
  if (!v) throw new Error(`the ${what} file ${file} is empty`);
  return v;
}
