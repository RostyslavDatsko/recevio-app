/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    create table users (
      id         uuid        primary key default gen_random_uuid(),
      email      text        not null unique,
      created_at timestamptz not null default now()
    );
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql('drop table users;');
};