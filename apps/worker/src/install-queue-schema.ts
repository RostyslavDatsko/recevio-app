// Creates the job queue tables (schema graphile_worker) in Postgres. Safe to run many times.
import { runMigrations } from 'graphile-worker';

await runMigrations({ connectionString: process.env.DATABASE_URL });
console.log('Queue schema is ready');