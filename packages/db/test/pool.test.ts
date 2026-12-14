// My checks that the app survives Postgres dropping a connection (a restart, a network blip).
// I drop a connection on purpose with pg_terminate_backend, like an admin would.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPool } from '../src/index.ts';

// On my machine the address is in the root .env; in CI DATABASE_URL is already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');
const url = process.env.DATABASE_URL;

const admin = new pg.Client({ connectionString: url });
beforeAll(() => admin.connect());
afterAll(() => admin.end());

// Ends this connection from the database side
async function dropConnection(client: pg.PoolClient) {
  const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
  return async () => {
    await admin.query('select pg_terminate_backend($1)', [rows[0]!.pid]);
    await new Promise((resolve) => setTimeout(resolve, 200)); // pg needs a moment to notice
  };
}

describe('createPool', () => {
  it('survives a dropped connection that rests in the pool', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pool = createPool(url!);
    const client = await pool.connect();
    const drop = await dropConnection(client);
    client.release(); // back to the pool, resting

    await drop();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Database connection failed'));
    // the pool opens a new connection, and the app goes on
    expect((await pool.query('select 1 as ok')).rows).toEqual([{ ok: 1 }]);
    await pool.end();
    log.mockRestore();
  });

  it('survives a dropped connection that is in use', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const pool = createPool(url!);
    const client = await pool.connect();
    const drop = await dropConnection(client);

    await drop();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Database connection failed'));
    // this connection is gone: its next query fails, and I give it back as broken
    await expect(client.query('select 1')).rejects.toThrow();
    client.release(true);
    expect((await pool.query('select 1 as ok')).rows).toEqual([{ ok: 1 }]);
    await pool.end();
    log.mockRestore();
  });
});