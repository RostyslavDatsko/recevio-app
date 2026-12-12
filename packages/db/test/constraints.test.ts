// Checks that the rules live in the database itself, not only in app code.
// Run: pnpm db:migrate, then pnpm test:db
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';

// Locally the address comes from the root .env; in CI it is already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

// Each test runs in its own transaction that we roll back, so the database stays clean.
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

async function newUser(email: string): Promise<string> {
  // every user needs a login id now, so I make one up from the email
  const { rows } = await client.query<{ id: string }>(
    'insert into users (auth_subject, email) values ($1, $2) returning id',
    [`test|${email}`, email],
  );
  return rows[0]!.id;
}

async function newReceipt(userId: string, sha256Hex: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into receipts (user_id, image_key, image_sha256)
     values ($1, $2, decode($3, 'hex')) returning id`,
    [userId, `receipts/${sha256Hex}.jpg`, sha256Hex],
  );
  return rows[0]!.id;
}

// Postgres error codes.
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';

describe('receipts schema', () => {
  it('stores an unknown total as null, not 0', async () => {
    const userId = await newUser('a@example.com');
    const receiptId = await newReceipt(userId, 'aa01');
    const { rows } = await client.query(
      'select total_cents, status from receipts where user_id = $1 and id = $2',
      [userId, receiptId],
    );
    expect(rows[0]).toEqual({ total_cents: null, status: 'uploaded' });
  });

  it('rejects the same photo twice', async () => {
    const userId = await newUser('a@example.com');
    await newReceipt(userId, 'aa02');
    await expect(newReceipt(userId, 'aa02')).rejects.toMatchObject({ code: UNIQUE_VIOLATION });
  });

  it("rejects an item that points to another user's receipt", async () => {
    const alice = await newUser('alice@example.com');
    const bob = await newUser('bob@example.com');
    const alicesReceipt = await newReceipt(alice, 'aa03');
    await expect(
      client.query(
        `insert into receipt_items (user_id, receipt_id, line_no, name, unit_price_cents, total_cents)
         values ($1, $2, 1, 'Milk', 499, 499)`,
        [bob, alicesReceipt],
      ),
    ).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
  });

  it('rejects a negative total', async () => {
    const userId = await newUser('a@example.com');
    const receiptId = await newReceipt(userId, 'aa04');
    await expect(
      client.query('update receipts set total_cents = -1 where user_id = $1 and id = $2', [
        userId,
        receiptId,
      ]),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it('rejects an unknown status', async () => {
    const userId = await newUser('a@example.com');
    const receiptId = await newReceipt(userId, 'aa05');
    await expect(
      client.query(`update receipts set status = 'lost' where user_id = $1 and id = $2`, [
        userId,
        receiptId,
      ]),
    ).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });

  it('deleting a receipt removes its items, taxes and AI runs', async () => {
    const userId = await newUser('a@example.com');
    const receiptId = await newReceipt(userId, 'aa06');
    const key = [userId, receiptId];
    await client.query(
      `insert into receipt_items (user_id, receipt_id, line_no, name, unit_price_cents, total_cents)
       values ($1, $2, 1, 'Milk', 499, 499)`,
      key,
    );
    await client.query(
      `insert into receipt_taxes (user_id, receipt_id, line_no, name, amount_cents)
       values ($1, $2, 1, 'HST', 65)`,
      key,
    );
    await client.query(
      `insert into extraction_runs (user_id, receipt_id, attempt, model, raw_output)
       values ($1, $2, 1, 'test-model', '{}')`,
      key,
    );

    await client.query('delete from receipts where user_id = $1 and id = $2', key);

    for (const table of ['receipt_items', 'receipt_taxes', 'extraction_runs']) {
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from ${table} where user_id = $1 and receipt_id = $2`,
        key,
      );
      expect(rows[0]?.n, table).toBe(0);
    }
  });
});