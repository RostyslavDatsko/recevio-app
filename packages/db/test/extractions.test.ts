// My checks for what the worker does to a receipt, on a real database.
// complete() runs its own transaction, so here I can't wrap every test in one and
// roll it back like receipts.test.ts does. Instead this run makes its own people and
// deletes them at the end: their receipts, tries, lines and taxes go with them.
import { randomUUID } from 'node:crypto';
import type { ReceiptV1 } from '@app/schema';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createExtractions, createUsers } from '../src/index.ts';

// On my machine the address is in the root .env; in CI DATABASE_URL is already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const users = createUsers(pool);
const extractions = createExtractions(pool);

// Everyone this run makes gets the same random tag, so I delete exactly them.
const tag = randomUUID();
const person = (name: string) => users.idForSubject(`test_${name}_${tag}`);

afterAll(async () => {
  await pool.query('delete from users where auth_subject like $1', [`%${tag}`]);
  await pool.end();
});

// A receipt as the API saved it. Each one gets its own random photo fingerprint,
// because one person can't have the same photo twice.
async function newReceipt(userId: string, status = 'uploaded'): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into receipts (user_id, status, image_key, image_sha256)
     values ($1, $2, 'receipts/test.jpg', sha256(gen_random_uuid()::text::bytea))
     returning id`,
    [userId, status],
  );
  return rows[0]!.id;
}

async function statusOf(receiptId: string): Promise<string | undefined> {
  const { rows } = await pool.query<{ status: string }>(
    'select status from receipts where id = $1',
    [receiptId],
  );
  return rows[0]?.status;
}

describe('extractions.start', () => {
  it('moves an uploaded receipt to processing and says where the photo is', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice);

    expect(await extractions.start(alice, receiptId)).toEqual({ imageKey: 'receipts/test.jpg' });
    expect(await statusOf(receiptId)).toBe('processing');
  });

  it('starts again after a crash or a failed try', async () => {
    const alice = await person('alice');
    const stuck = await newReceipt(alice, 'processing');
    const failed = await newReceipt(alice, 'failed');

    expect(await extractions.start(alice, stuck)).toEqual({ imageKey: 'receipts/test.jpg' });
    expect(await extractions.start(alice, failed)).toEqual({ imageKey: 'receipts/test.jpg' });
    expect(await statusOf(failed)).toBe('processing');
  });

  it('leaves a read receipt and one waiting for a person alone', async () => {
    const alice = await person('alice');
    const done = await newReceipt(alice, 'done');
    const review = await newReceipt(alice, 'needs_review');

    expect(await extractions.start(alice, done)).toBeUndefined();
    expect(await extractions.start(alice, review)).toBeUndefined();
    expect(await statusOf(done)).toBe('done');
    expect(await statusOf(review)).toBe('needs_review');
  });

  it("never starts someone else's receipt", async () => {
    const alice = await person('alice');
    const bob = await person('bob');
    const receiptId = await newReceipt(alice);

    expect(await extractions.start(bob, receiptId)).toBeUndefined();
    expect(await statusOf(receiptId)).toBe('uploaded');
  });
});

// The tries of one receipt, oldest first.
async function runsOf(receiptId: string) {
  const { rows } = await pool.query<{
    attempt: number;
    model: string;
    raw_output: unknown;
    error: string | null;
  }>(
    `select attempt, model, raw_output, error from extraction_runs
     where receipt_id = $1 order by attempt`,
    [receiptId],
  );
  return rows;
}

describe('extractions.saveRun', () => {
  it('numbers the tries of a receipt 1, 2, 3', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice, 'processing');
    const run = { userId: alice, receiptId };

    expect(await extractions.saveRun({ ...run, model: 'claude-haiku-5-5' })).toBe(1);
    expect(await extractions.saveRun({ ...run, model: 'claude-sonnet-5-5' })).toBe(2);
    expect(await extractions.saveRun({ ...run, model: 'claude-haiku-5-5' })).toBe(3);
  });

  it('keeps the raw answer and the error as they came', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice, 'processing');
    const answer = { totalCents: 1898, usage: { input_tokens: 1500, output_tokens: 300 } };

    await extractions.saveRun({ userId: alice, receiptId, model: 'claude-haiku-5-5', rawOutput: answer });
    await extractions.saveRun({ userId: alice, receiptId, model: 'claude-sonnet-5-5', error: 'overloaded' });

    expect(await runsOf(receiptId)).toEqual([
      { attempt: 1, model: 'claude-haiku-5-5', raw_output: answer, error: null },
      { attempt: 2, model: 'claude-sonnet-5-5', raw_output: null, error: 'overloaded' },
    ]);
  });

  it('counts the tries of each receipt on its own', async () => {
    const alice = await person('alice');
    const first = await newReceipt(alice, 'processing');
    const second = await newReceipt(alice, 'processing');

    await extractions.saveRun({ userId: alice, receiptId: first, model: 'claude-haiku-5-5' });

    expect(await extractions.saveRun({ userId: alice, receiptId: second, model: 'claude-haiku-5-5' })).toBe(1);
  });

  it("won't attach a try to someone else's receipt", async () => {
    const alice = await person('alice');
    const bob = await person('bob');
    const receiptId = await newReceipt(alice, 'processing');

    await expect(
      extractions.saveRun({ userId: bob, receiptId, model: 'claude-haiku-5-5' }),
    ).rejects.toThrow('violates foreign key constraint');
  });
});

// A small receipt the way the AI returns it: a weighed line, a line on sale, and HST.
const groceries: ReceiptV1 = {
  merchant: { name: 'Loblaws', address: '60 Carlton St, Toronto ON' },
  purchasedOn: '2026-12-01',
  dateAmbiguous: false,
  paymentMethod: 'Debit',
  currency: 'CAD',
  items: [
    { name: 'Apples', quantity: 0.732, unitPriceCents: 499, originalUnitPriceCents: null, discountCents: 0, totalCents: 365 },
    { name: 'Bread', quantity: 2, unitPriceCents: 350, originalUnitPriceCents: 399, discountCents: 0, totalCents: 700 },
  ],
  taxes: [{ name: 'HST', amountCents: 138 }],
  subtotalCents: 1065,
  discountCents: 0,
  totalCents: 1203,
};

// What is saved for a receipt. Postgres sends bigint and numeric back as text,
// so I turn them into numbers in SQL (::int, ::float8).
async function savedFields(receiptId: string) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `select status, merchant_name, merchant_address, purchased_on::text, payment_method,
            currency, subtotal_cents::int, discount_cents::int, total_cents::int
     from receipts where id = $1`,
    [receiptId],
  );
  return rows[0];
}

async function savedLines(receiptId: string) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `select line_no, name, quantity::float8, unit_price_cents::int,
            original_unit_price_cents::int, discount_cents::int, total_cents::int
     from receipt_items where receipt_id = $1 order by line_no`,
    [receiptId],
  );
  return rows;
}

async function savedTaxes(receiptId: string) {
  const { rows } = await pool.query<Record<string, unknown>>(
    `select line_no, name, amount_cents::int
     from receipt_taxes where receipt_id = $1 order by line_no`,
    [receiptId],
  );
  return rows;
}

describe('extractions.complete', () => {
  it('saves what the AI read and marks the receipt done', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice, 'processing');

    expect(await extractions.complete(alice, receiptId, groceries)).toBe(true);

    expect(await savedFields(receiptId)).toEqual({
      status: 'done',
      merchant_name: 'Loblaws',
      merchant_address: '60 Carlton St, Toronto ON',
      purchased_on: '2026-12-01',
      payment_method: 'Debit',
      currency: 'CAD',
      subtotal_cents: 1065,
      discount_cents: 0,
      total_cents: 1203,
    });
    expect(await savedLines(receiptId)).toEqual([
      { line_no: 1, name: 'Apples', quantity: 0.732, unit_price_cents: 499, original_unit_price_cents: null, discount_cents: 0, total_cents: 365 },
      { line_no: 2, name: 'Bread', quantity: 2, unit_price_cents: 350, original_unit_price_cents: 399, discount_cents: 0, total_cents: 700 },
    ]);
    expect(await savedTaxes(receiptId)).toEqual([{ line_no: 1, name: 'HST', amount_cents: 138 }]);
  });

  it('saves a receipt only once', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice, 'processing');

    await extractions.complete(alice, receiptId, groceries);

    expect(await extractions.complete(alice, receiptId, groceries)).toBe(false);
    expect(await savedLines(receiptId)).toHaveLength(2);
  });

  it("never completes someone else's receipt", async () => {
    const alice = await person('alice');
    const bob = await person('bob');
    const receiptId = await newReceipt(alice, 'processing');

    expect(await extractions.complete(bob, receiptId, groceries)).toBe(false);
    expect(await statusOf(receiptId)).toBe('processing');
    expect(await savedLines(receiptId)).toEqual([]);
  });

  it('saves nothing at all when one part fails', async () => {
    const alice = await person('alice');
    const receiptId = await newReceipt(alice, 'processing');
    // The database won't take a negative tax. Taxes go in last, so by then the
    // receipt and its lines are already written, and the transaction must undo them.
    const broken = { ...groceries, taxes: [{ name: 'HST', amountCents: -1 }] };

    await expect(extractions.complete(alice, receiptId, broken)).rejects.toThrow(
      'violates check constraint',
    );

    expect(await savedFields(receiptId)).toMatchObject({ status: 'processing', merchant_name: null });
    expect(await savedLines(receiptId)).toEqual([]);
  });
});

describe('extractions.markNeedsReview and markFailed', () => {
  it('move a receipt out of processing', async () => {
    const alice = await person('alice');
    const unclear = await newReceipt(alice, 'processing');
    const broken = await newReceipt(alice, 'processing');

    await extractions.markNeedsReview(alice, unclear);
    await extractions.markFailed(alice, broken);

    expect(await statusOf(unclear)).toBe('needs_review');
    expect(await statusOf(broken)).toBe('failed');
  });

  it('never overwrite a receipt that is already read', async () => {
    const alice = await person('alice');
    const done = await newReceipt(alice, 'done');

    await extractions.markNeedsReview(alice, done);
    await extractions.markFailed(alice, done);

    expect(await statusOf(done)).toBe('done');
  });
});