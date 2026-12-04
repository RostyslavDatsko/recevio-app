/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    create table receipt_items (
      user_id                   uuid          not null,
      receipt_id                uuid          not null,
      line_no                   int           not null,  -- order on the receipt
      name                      text          not null,
      quantity                  numeric(10,3) not null default 1 check (quantity > 0),
      unit_price_cents          bigint        not null,
      original_unit_price_cents bigint,
      discount_cents            bigint        not null default 0 check (discount_cents >= 0),
      total_cents               bigint        not null,
      primary key (user_id, receipt_id, line_no),
      -- composite key: an item can only belong to a receipt of the same user
      foreign key (user_id, receipt_id) references receipts (user_id, id) on delete cascade
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('drop table receipt_items;');
};