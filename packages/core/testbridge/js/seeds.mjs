import { sql } from 'kysely';
import { SEEDED } from './correspondence.mjs';

export const idOf = (table, index) =>
  `${SEEDED}${String(table).padStart(4, '0')}-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const USERS = [1, 2].map((index) => ({
  id: idOf(1, index),
  sub: `sub ${index}`,
  name: `User ${index}`,
  email: `user${index}@example.test`,
}));
export const CONNECTIONS = USERS.map(({ id }, index) => ({
  id: idOf(2, index + 1),
  userId: id,
  type: 'immich',
  name: 'Immich',
  clientName: 'Immich',
}));
export const SESSIONS = [
  { userId: USERS[0].id, kind: 'web', accessToken: 'first' },
  { userId: USERS[0].id, kind: 'web', accessToken: 'second' },
  { userId: USERS[0].id, kind: 'device', accessToken: 'device', connectionId: CONNECTIONS[0].id },
  { userId: USERS[0].id, kind: null, accessToken: 'old' },
  { userId: USERS[1].id, kind: 'web', accessToken: 'other' },
].map((session, index) => ({ id: idOf(3, index + 1), connectionId: null, ...session }));

export const insert = (db, table, rows) => db.insertInto(table).values(rows).execute();

/** Two users: the first has two browsers, a device and a session from before sessions had a kind. */
export const seedAccounts = async (db) => {
  await insert(db, 'users', USERS);
  await insert(db, 'connections', CONNECTIONS);
  await insert(db, 'sessions', SESSIONS);
};

/** Makes the statements that name the column fail until the returned function is called. */
export const breakColumn = async (databases, table, column) => {
  const rename = async (from, to) => {
    for (const { db } of databases) {
      await sql`alter table ${sql.table(table)} rename column ${sql.ref(from)} to ${sql.ref(to)}`.execute(db);
    }
  };
  await rename(column, 'broken');
  return () => rename('broken', column);
};

export const cookieOf = (accessToken) => ({ cookie: `yucca-access-token=${accessToken}` });
