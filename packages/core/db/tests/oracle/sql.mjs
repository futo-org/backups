import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtures, kysely, lines, recordingDatabase } from './toolchain.mjs';

const { sql } = kysely;
const db = recordingDatabase([]);
const at = new Date('2026-01-02T03:04:05.123Z');

const cases = {
  update: db
    .updateTable('repositories')
    .set({ name: 'n', worm: true, connectionId: null })
    .where('id', '=', 'r')
    .returningAll(),
  updateOmitsUndefined: db.updateTable('repositories').set({ name: undefined, worm: false }).where('id', '=', 'r'),
  updateEmpty: db.updateTable('repositories').set({}).where('id', '=', 'r'),
  updateEmptyReturning: db.updateTable('repositories').set({ name: undefined }).returningAll(),
  updateExpression: db
    .updateTable('settings')
    .set({ updatedAt: at, attempts: sql`"attempts" + 1`, value: 'v' })
    .where('scope', '=', 's')
    .where('updatedAt', '<', at),
  insert: db.insertInto('users').values({ sub: 's', name: null, disabled: false, createdAt: at }).returningAll(),
  insertOmitsUndefined: db.insertInto('users').values({ sub: 's', name: undefined, email: 'e' }),
  insertEmptyRow: db.insertInto('users').values({}),
  insertNoRows: db.insertInto('users').values([]),
  insertRows: db.insertInto('users').values([
    { sub: 'a', name: 'x' },
    { sub: 'b', email: 'e' },
    { sub: 'c', name: undefined, email: null },
  ]),
  insertRowsUndefinedEverywhere: db.insertInto('users').values([
    { sub: 'a', name: undefined },
    { sub: 'b', name: undefined },
  ]),
  insertExpression: db.insertInto('users').values({ sub: 's', createdAt: sql`now()`, name: 'n' }),
  upsert: db
    .insertInto('settings')
    .values({ scope: 's', value: 'v' })
    .onConflict((oc) => oc.column('scope').doUpdateSet({ value: 'v', updatedAt: at }))
    .returningAll(),
  upsertEmpty: db
    .insertInto('settings')
    .values({ scope: 's' })
    .onConflict((oc) => oc.column('scope').doUpdateSet({ value: undefined }))
    .returningAll(),
  selectFiltered: db
    .selectFrom('users')
    .selectAll()
    .where('sub', '=', 's')
    .where('id', 'in', ['a', 'b', 'c'])
    .orderBy('createdAt', 'desc')
    .limit(21)
    .offset(40),
  selectUnfiltered: db.selectFrom('users').selectAll().orderBy('createdAt', 'desc').limit(21),
  selectIn: db.selectFrom('users').select('id').where('id', 'in', ['a']),
  selectInEmpty: db.selectFrom('users').select('id').where('id', 'in', []),
  selectKeyset: db
    .selectFrom('users')
    .selectAll()
    .where('sub', 'like', '%x%')
    .where(sql`("createdAt", "id") < (select "createdAt", "id" from "users" where "id" = ${'cursor'})`)
    .orderBy('createdAt', 'desc')
    .limit(3),
  updateQualified: db.updateTable('public.users').set({ 'users.name': 'n' }).where('users.id', '=', 'u'),
  insertQualified: db.insertInto('public.users').values({ 'users.name': 'n' }),
  selectInQualified: db.selectFrom('users').select('id').where('public.users.id', 'in', ['a']),
  delete: db.deleteFrom('users').where('id', 'in', ['a', 'b']),
  identifier: db.selectFrom('we"ird').select('id'),
};

const param = (value) => {
  if (value === null) return ['null'];
  if (value instanceof Date) return ['date', value.getTime()];
  return [typeof value, String(value)];
};

const vectors = Object.entries(cases).map(([name, query]) => {
  const { sql: text, parameters } = query.compile();
  return [name, text, parameters.map(param)];
});

await writeFile(join(fixtures, 'sql.jsonl'), lines(vectors));
