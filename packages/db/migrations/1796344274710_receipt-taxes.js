/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    create table receipt_taxes (
      user_id      uuid   not null,
      receipt_id   uuid   not null,
      line_no      int    not null,
      name         text   not null,  -- as printed: 'HST', 'GST 5%'
      amount_cents bigint not null check (amount_cents >= 0),
      primary key (user_id, receipt_id, line_no),
      foreign key (user_id, receipt_id) references receipts (user_id, id) on delete cascade
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('drop table receipt_taxes;');
};