// My checks for "find or create a user". They need a real database:
// I run pnpm db:migrate first, then pnpm test:db.
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createUsers } from '../src/index.ts';

// On my machine the address is in the root .env; in CI DATABASE_URL is already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const users = createUsers(client);

// Every test runs in a transaction that I roll back, so nothing stays in the database.
beforeAll(async () => {
  await client.connect();
});
afterAll(async () => {
  await client.end();
});
beforeEach(async () => {
  await client.query('begin');
});
afterEach(async () => {
  await client.query('rollback');
});

describe('users.idForSubject', () => {
  it('creates a user on the first visit', async () => {
    const id = await users.idForSubject('user_abc');

    const { rows } = await client.query('select auth_subject from users where id = $1', [id]);
    expect(rows).toEqual([{ auth_subject: 'user_abc' }]);
  });

  it('returns the same id on every visit', async () => {
    const first = await users.idForSubject('user_abc');
    const second = await users.idForSubject('user_abc');

    expect(second).toBe(first);
  });

  it('gives different people different ids', async () => {
    const alice = await users.idForSubject('user_alice');
    const bob = await users.idForSubject('user_bob');

    expect(alice).not.toBe(bob);
  });

  it('rejects two users with the same login id', async () => {
    await users.idForSubject('user_abc');

    // the database itself has to say no, not only my code
    await expect(
      client.query(`insert into users (auth_subject) values ('user_abc')`),
    ).rejects.toMatchObject({ code: '23505' }); // unique violation
  });
});