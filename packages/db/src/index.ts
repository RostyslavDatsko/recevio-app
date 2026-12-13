import pg from 'pg';

export { createExtractions, type Extractions } from './extractions.ts';
export { createReceipts, type Receipts, type SubmittedReceipt } from './receipts.ts';
export { createUsers, type Users } from './users.ts';

// One shared pool of database connections for the whole app.
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString });
}