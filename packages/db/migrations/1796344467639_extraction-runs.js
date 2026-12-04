/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    create table extraction_runs (
      user_id    uuid        not null,
      receipt_id uuid        not null,
      attempt    int         not null,
      model      text        not null,
      raw_output jsonb,                  -- raw AI response
      error      text,
      created_at timestamptz not null default now(),
      primary key (user_id, receipt_id, attempt),
      foreign key (user_id, receipt_id) references receipts (user_id, id) on delete cascade
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('drop table extraction_runs;');
};