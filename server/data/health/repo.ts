// Health: is the database answering?
import { sql } from '../../platform/db/index.ts';
import type { Db } from '../db.ts';

export async function ping(exec: Db): Promise<void> {
  await sql`SELECT 1`.execute(exec);
}
