// My checks for finding a receipt by its photo. They need a real database:
// I run pnpm db:migrate first, then pnpm test:db.
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createReceipts, createUsers } from '../src/index.ts';

// On my machine the address is in the root .env; in CI DATABASE_URL is already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const users = createUsers(client);
const receipts = createReceipts(client);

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

const photo = 'ab'.repeat(32); // a SHA-256 in hex is 64 characters

async function newReceipt(userId: string, sha256: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into receipts (user_id, image_key, image_sha256)
     values ($1, 'receipts/test.jpg', decode($2, 'hex')) returning id`,
    [userId, sha256],
  );
  return rows[0]!.id;
}

describe('receipts.idForPhoto', () => {
  it('finds the receipt for a photo this person already sent', async () => {
    const alice = await users.idForSubject('user_alice');
    const receiptId = await newReceipt(alice, photo);

    expect(await receipts.idForPhoto(alice, photo)).toBe(receiptId);
  });

  it('finds nothing for a new photo', async () => {
    const alice = await users.idForSubject('user_alice');

    expect(await receipts.idForPhoto(alice, photo)).toBeUndefined();
  });

  it("never finds someone else's receipt", async () => {
    const alice = await users.idForSubject('user_alice');
    const bob = await users.idForSubject('user_bob');
    await newReceipt(alice, photo);

    expect(await receipts.idForPhoto(bob, photo)).toBeUndefined();
  });
});