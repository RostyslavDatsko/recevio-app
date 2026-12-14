import type { ReceiptV1 } from '@app/schema';
import type pg from 'pg';

// One try of reading a receipt with AI. I keep the raw answer, so I can always see
// where a number came from, and read old receipts again when the schema changes.
export type ExtractionRun = {
  userId: string;
  receiptId: string;
  model: string;
  rawOutput?: unknown; // the model's answer as it came, token counts included
  error?: string; // why this try gave no receipt: an unusable answer, or sums that don't add up
};

// What the worker does to a receipt while it reads it with AI.
// The queue retries jobs, so every function here is safe to call again.
export type Extractions = {
  // Moves the receipt to processing and says where its photo is. Returns nothing
  // when there is nothing to do: the receipt is already read (done), waits for
  // a person (needs_review), or belongs to someone else.
  start(userId: string, receiptId: string): Promise<{ imageKey: string } | undefined>;
  // Saves one try and returns its number: 1, 2, 3...
  saveRun(run: ExtractionRun): Promise<number>;
  // The numbers add up: saves what the AI read and marks the receipt done.
  // Returns false when there was nothing to save: the receipt is not in processing
  // (already done by an earlier try) or belongs to someone else.
  complete(userId: string, receiptId: string, receipt: ReceiptV1): Promise<boolean>;
  // Both models read the receipt, but the numbers don't add up: a person checks it.
  markNeedsReview(userId: string, receiptId: string): Promise<void>;
  // Technical errors on every attempt: the person sees "Try again".
  markFailed(userId: string, receiptId: string): Promise<void>;
};

// complete() needs connect(): a transaction has to run on one connection.
export function createExtractions(db: Pick<pg.Pool, 'query' | 'connect'>): Extractions {
  // I only move a receipt out of processing, so a late error can never
  // overwrite a receipt that another try has already finished.
  async function finish(userId: string, receiptId: string, status: 'needs_review' | 'failed') {
    await db.query(
      `update receipts set status = $3
       where user_id = $1 and id = $2 and status = 'processing'`,
      [userId, receiptId, status],
    );
  }

  return {
    async start(userId, receiptId) {
      // processing is allowed too: if the worker crashed halfway, the retry starts over.
      // failed is allowed for the "Try again" button.
      const { rows } = await db.query<{ image_key: string }>(
        `update receipts set status = 'processing'
         where user_id = $1 and id = $2 and status in ('uploaded', 'processing', 'failed')
         returning image_key`,
        [userId, receiptId],
      );
      const row = rows[0];
      return row ? { imageKey: row.image_key } : undefined;
    },

    async saveRun({ userId, receiptId, model, rawOutput, error }) {
      // The next number is one more than this receipt's last try. If two tries ever
      // race for the same number, the primary key stops one and the queue retries it.
      const { rows } = await db.query<{ attempt: number }>(
        `insert into extraction_runs (user_id, receipt_id, attempt, model, raw_output, error)
         select $1, $2, coalesce(max(attempt), 0) + 1, $3, $4::jsonb, $5
         from extraction_runs
         where user_id = $1 and receipt_id = $2
         returning attempt`,
        // I turn the answer into JSON text myself: pg would send a bare array as a Postgres array
        [userId, receiptId, model, rawOutput === undefined ? null : JSON.stringify(rawOutput), error ?? null],
      );
      const row = rows[0];
      if (!row) throw new Error(`Try for receipt ${receiptId} was not saved`);
      return row.attempt;
    },

    async complete(userId, receiptId, receipt) {
      // The receipt, its lines and its taxes are several statements. A transaction
      // makes them one: if any of them fails, Postgres undoes all of them.
      // It must run on one connection, so I take one from the pool and give it back.
      const client = await db.connect();
      try {
        await client.query('begin');

        // The status check makes a second call do nothing, so lines are never saved twice.
        // dateAmbiguous has no column yet, so I don't save it.
        const updated = await client.query(
          `update receipts set
             status = 'done',
             merchant_name = $3, merchant_address = $4, purchased_on = $5,
             payment_method = $6, currency = $7,
             subtotal_cents = $8, discount_cents = $9, total_cents = $10
           where user_id = $1 and id = $2 and status = 'processing'`,
          [
            userId,
            receiptId,
            receipt.merchant.name,
            receipt.merchant.address,
            receipt.purchasedOn,
            receipt.paymentMethod,
            receipt.currency,
            receipt.subtotalCents,
            receipt.discountCents,
            receipt.totalCents,
          ],
        );
        if (updated.rowCount === 0) {
          await client.query('rollback');
          return false;
        }

        // Lines are numbered from 1 in the order they are printed on the receipt.
        // There are at most 500 (the schema says so), so one insert per line is fine.
        for (const [index, item] of receipt.items.entries()) {
          await client.query(
            `insert into receipt_items (user_id, receipt_id, line_no, name, quantity,
               unit_price_cents, original_unit_price_cents, discount_cents, total_cents)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              userId,
              receiptId,
              index + 1,
              item.name,
              item.quantity,
              item.unitPriceCents,
              item.originalUnitPriceCents,
              item.discountCents,
              item.totalCents,
            ],
          );
        }
        for (const [index, tax] of receipt.taxes.entries()) {
          await client.query(
            `insert into receipt_taxes (user_id, receipt_id, line_no, name, amount_cents)
             values ($1, $2, $3, $4, $5)`,
            [userId, receiptId, index + 1, tax.name, tax.amountCents],
          );
        }

        await client.query('commit');
        return true;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        // Back to the pool, whatever happened. Without this the pool runs out of connections.
        client.release();
      }
    },

    markNeedsReview: (userId, receiptId) => finish(userId, receiptId, 'needs_review'),
    markFailed: (userId, receiptId) => finish(userId, receiptId, 'failed'),
  };
}