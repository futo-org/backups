import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';

export const recordingDatabase = (answer = () => []) => {
  const log = [];
  const inTransaction = new Set();
  const connect = async () => {
    const connection = {
      executeQuery: async ({ sql, parameters }) => {
        if (inTransaction.size > 0 && !inTransaction.has(connection)) {
          log.push('outside the open transaction');
        }
        log.push([sql, [...parameters]]);
        const rows = answer(sql, parameters);
        return { rows, numAffectedRows: BigInt(rows.length) };
      },
    };
    return connection;
  };
  const finish = (outcome) => async (connection) => {
    inTransaction.delete(connection);
    log.push(outcome);
  };
  const driver = {
    init: async () => {},
    acquireConnection: connect,
    beginTransaction: async (connection) => {
      inTransaction.add(connection);
      log.push('begin');
    },
    commitTransaction: finish('commit'),
    rollbackTransaction: finish('rollback'),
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
