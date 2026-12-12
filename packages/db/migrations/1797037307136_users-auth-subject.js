/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const up = (pgm) => {
  pgm.sql(`
    -- the login provider's id for this person (the token's "sub")
    alter table users add column auth_subject text not null unique;

    -- tokens don't always carry an email, so it is optional now
    alter table users alter column email drop not null;
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export const down = (pgm) => {
  pgm.sql(`
    alter table users alter column email set not null;
    alter table users drop column auth_subject;
  `);
};