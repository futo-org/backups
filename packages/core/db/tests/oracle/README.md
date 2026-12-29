# Oracle scripts

The fixtures in `tests/fixtures` and the files in `migrations` are produced by the TypeScript code and its libraries, never
by hand. They need a PostgreSQL 18 reachable through `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USERNAME` and
`POSTGRES_PASSWORD`; the scripts and the tests create and drop their own databases.

```bash
node migrations.mjs                                    # migrations/<set>/*.sql from the TypeScript migrations
TZ=UTC node values.mjs                                 # result decoding by postgres.js
node queries.mjs                                       # parameters, errors, connection failures
node sql.mjs                                           # Kysely query text
node sessions.mjs                                      # transaction.ts and database.repository.ts
node migrator.mjs                                      # Kysely Migrator, statement digests, environment variants
cargo test -p db --features postgres-tests

cargo build -p db --example migrate
PG_DUMP="pg_dump -h localhost -U postgres" node differential.mjs target/debug/examples/migrate
```

`differential.mjs` starts from every migration with seeded rows, finishes once with TypeScript and once with Rust in both
directions, and compares `pg_dump` output and the bookkeeping tables. It also steps down and runs every environment variant.
