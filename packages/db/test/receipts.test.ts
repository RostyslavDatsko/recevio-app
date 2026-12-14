// My checks for receipts. They need a real database with the job queue in it:
// I run pnpm db:migrate and pnpm queue:schema first, then pnpm test:db.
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

// graphile-worker hides job payloads from its public view, so I peek at its own table.
async function queuedJobs() {
  const { rows } = await client.query<{ payload: unknown }>(
    `select job.payload from graphile_worker._private_jobs job
     join graphile_worker._private_tasks task on task.id = job.task_id
     where task.identifier = 'extract_receipt'`,
  );
  return rows.map((row) => row.payload);
}

describe('receipts.submit', () => {
  const receiptId = '0193b4a0-7c3e-7d2a-9f1e-3b5c8d9e0a1f';

  it('saves the receipt and queues one job to read it', async () => {
    const alice = await users.idForSubject('user_alice');

    const saved = await receipts.submit({ userId: alice, receiptId, imageKey: 'receipts/a.jpg', sha256: photo });

    expect(saved).toEqual({ receiptId, status: 'uploaded' });
    expect(await receipts.idForPhoto(alice, photo)).toBe(receiptId);
    expect(await queuedJobs()).toEqual([{ userId: alice, receiptId }]);
  });

  it('keeps one receipt and one job when the client sends submit twice', async () => {
    const alice = await users.idForSubject('user_alice');
    const receipt = { userId: alice, receiptId, imageKey: 'receipts/a.jpg', sha256: photo };

    await receipts.submit(receipt);
    const again = await receipts.submit(receipt);

    expect(again).toEqual({ receiptId, status: 'uploaded' });
    expect(await queuedJobs()).toHaveLength(1);
  });

  it('returns the first receipt when the same photo comes under a new id', async () => {
    const alice = await users.idForSubject('user_alice');
    await receipts.submit({ userId: alice, receiptId, imageKey: 'receipts/a.jpg', sha256: photo });

    const otherId = '0193b4a0-7c3e-7d2a-9f1e-3b5c8d9e0aff';
    const again = await receipts.submit({ userId: alice, receiptId: otherId, imageKey: 'receipts/b.jpg', sha256: photo });

    expect(again).toEqual({ receiptId, status: 'uploaded' });
    expect(await queuedJobs()).toHaveLength(1);
  });

  it('gives the job 5 attempts', async () => {
    const alice = await users.idForSubject('user_alice');

    await receipts.submit({ userId: alice, receiptId, imageKey: 'receipts/a.jpg', sha256: photo });

    const { rows } = await client.query<{ max_attempts: number }>(
      `select max_attempts from graphile_worker.jobs where task_identifier = 'extract_receipt'`,
    );
    expect(rows).toEqual([{ max_attempts: 5 }]);
  });
});

