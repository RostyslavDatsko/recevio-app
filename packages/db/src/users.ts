import type pg from 'pg';

export type Users = {
  // Returns our user id for a login id from the token.
  // Creates the user on their first visit.
  idForSubject(subject: string): Promise<string>;
};

export function createUsers(db: Pick<pg.Pool, 'query'>): Users {
  async function find(subject: string): Promise<string | undefined> {
    const { rows } = await db.query<{ id: string }>(
      'select id from users where auth_subject = $1',
      [subject],
    );
    return rows[0]?.id;
  }

  return {
    async idForSubject(subject) {
      const existing = await find(subject);
      if (existing) return existing;

      const { rows } = await db.query<{ id: string }>(
        `insert into users (auth_subject) values ($1)
         on conflict (auth_subject) do nothing
         returning id`,
        [subject],
      );
      if (rows[0]) return rows[0].id;

      // Another request created this user a moment ago: read theirs.
      const created = await find(subject);
      if (!created) throw new Error(`User ${subject} was not found or created`);
      return created;
    },
  };
}