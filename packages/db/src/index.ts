import pg from 'pg';

export { createExtractions, type Extractions } from './extractions.ts';
export { createReceipts, type Receipts, type SubmittedReceipt } from './receipts.ts';
export { createUsers, type Users } from './users.ts';

// One shared pool of database connections for the whole app.
export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  // A connection can break, for example when Postgres restarts. pg reports it as an
  // 'error' event, and an 'error' event with no listener crashes the whole process.
  // pg drops the broken connection by itself, so all I do here is write it down.
  const logError = (error: Error) => console.error(`Database connection failed: ${error.message}`);
  pool.on('error', logError); // a connection resting in the pool
  pool.on('connect', (client) => client.on('error', logError)); // a connection in use
  return pool;
}