import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';

export const recordingDatabase = (answer = () => []) => {
  const log = [];
  const connection = {
    executeQuery: async ({ sql, parameters }) => {
      log.push([sql, [...parameters]]);
      const rows = answer(sql, parameters);
      return { rows, numAffectedRows: BigInt(rows.length) };
    },
  };
  const driver = {
    init: async () => {},
    acquireConnection: async () => connection,
    beginTransaction: async () => void log.push('begin'),
    commitTransaction: async () => void log.push('commit'),
    rollbackTransaction: async () => void log.push('rollback'),
    releaseConnection: async () => {},
    destroy: async () => {},
  };
  const dialect = {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => driver,
    createIntrospector: (db) => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  };
  return { db: new Kysely({ dialect }), log };
};
