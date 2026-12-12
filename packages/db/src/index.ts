import pg from 'pg';

export { createUsers, type Users } from './users.ts';

// One shared pool of database connections for the whole app.
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString });
}