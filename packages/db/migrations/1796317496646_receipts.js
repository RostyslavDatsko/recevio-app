/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    create table receipts (
      user_id          uuid        not null references users (id) on delete cascade,
      id               uuid        not null default gen_random_uuid(),
      status           text        not null default 'uploaded'
                       check (status in ('uploaded', 'processing', 'done', 'needs_review', 'failed')),
      image_key        text        not null,  -- where the photo is stored
      image_sha256     bytea       not null,  -- file fingerprint: same photo twice won't create two receipts
      merchant_name    text,
      merchant_address text,
      purchased_on     date,
      payment_method   text,
      currency         char(3),
      subtotal_cents   bigint      check (subtotal_cents >= 0),
      discount_cents   bigint      not null default 0 check (discount_cents >= 0),
      total_cents      bigint      check (total_cents >= 0),  -- null = not read yet, not zero
      schema_version   text        not null default 'receipt.v1',
      created_at       timestamptz not null default now(),
      primary key (user_id, id),
      unique (user_id, image_sha256)
    );

    create index receipts_user_date_idx on receipts (user_id, purchased_on desc);
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('drop table receipts;');
};