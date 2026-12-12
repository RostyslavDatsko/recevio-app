import type pg from 'pg';

export type Receipts = {
  // If this person already sent this exact photo, returns that receipt's id.
  idForPhoto(userId: string, sha256: string): Promise<string | undefined>;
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
  };
}