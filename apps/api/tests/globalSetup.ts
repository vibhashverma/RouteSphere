import { migrate } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';
import { seed } from '../src/db/seed.js';

export default async function setup() {
  await migrate(false);
  await seed(true); // fresh synthetic data in the TEST database only
  await pool.end();
}
