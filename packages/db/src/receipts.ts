import type pg from 'pg';

export type SubmittedReceipt = { receiptId: string; status: string };

export type Receipts = {
  // If this person already sent this exact photo, returns that receipt's id.
  idForPhoto(userId: string, sha256: string): Promise<string | undefined>;
  // Saves the receipt and queues the job that reads it with AI. Safe to call again:
  // a retry gets the same receipt back and never queues a second job.
  submit(receipt: {
    userId: string;
    receiptId: string;
    imageKey: string;
    sha256: string;
  }): Promise<SubmittedReceipt>;
};

export function createReceipts(db: Pick<pg.Pool, 'query'>): Receipts {
  return {
    async idForPhoto(userId, sha256) {
      // I always filter by user_id first, so I can never see someone else's receipts
      const { rows } = await db.query<{ id: string }>(
        `select id from receipts where user_id = $1 and image_sha256 = decode($2, 'hex')`,
        [userId, sha256],
      );
      return rows[0]?.id;
    },

    async submit({ userId, receiptId, imageKey, sha256 }) {
      // One SQL statement is all-or-nothing in Postgres: either the receipt and its job
      // are both saved, or neither is. The job is added only for a receipt that is new.
      const created = await db.query<{ id: string; status: string }>(
        `with new_receipt as (
           insert into receipts (user_id, id, image_key, image_sha256)
           values ($1, $2, $3, decode($4, 'hex'))
           on conflict do nothing
           returning id, status
         )
         select new_receipt.id, new_receipt.status
         from new_receipt,
              graphile_worker.add_job(
                'extract_receipt',
                json_build_object('userId', $1::uuid, 'receiptId', new_receipt.id),
                -- 5 tries, not the queue's usual 25: a network blip is survived,
                -- and a hopeless receipt ends as failed in minutes, not days
                max_attempts => 5
              )`,
        [userId, receiptId, imageKey, sha256],
      );

      // Nothing new: this receipt id was sent before (a retry), or this photo
      // is already saved under another id. Either way I return the receipt that has it.
      const { rows } =
        created.rows.length > 0
          ? created
          : await db.query<{ id: string; status: string }>(
              `select id, status from receipts
               where user_id = $1 and (id = $2 or image_sha256 = decode($3, 'hex'))
               order by id = $2 desc
               limit 1`,
              [userId, receiptId, sha256],
            );

      const row = rows[0];
      if (!row) throw new Error(`Receipt ${receiptId} was neither saved nor found`);
      return { receiptId: row.id, status: row.status };
    },
  };
}