# Rust core

The core of FUTO Backups is a Cargo workspace. `yucca-api` runs it as native binaries, Immich and the standalone
container load it through a Node addon, and the desktop apps link it through a C ABI.

## Layout

| Path | Crate | Contents |
|---|---|---|
| `packages/core/js-compat` | `js-compat` | JavaScript semantics the wire format depends on: `JsValue`, `JSON.stringify`, V8's `JSON.parse` errors, number and date formatting, UTF-16 strings, `qs`, `cron` 4.4.0, collation, countries, `html-to-text`, `marked` |
| `packages/core/component-macros` | `component-macros` | `#[component]`, `#[derive(Model)]`, `#[derive(Row)]` |
| `packages/core/component` | `component` | `Ctx` and its host seams, `Error`, `Value`, the override lookup used by the test bridge |
| `packages/core/db` | `db` | `Db`, `SqlParam`, `Row`, transactions, session locks, the Kysely compatible migrator, tokio-postgres and host executors |
| `packages/core/http` | `http-server` | ordered router, body stage, schema combinators, OpenAPI output, error bodies, response headers |
| `packages/core/telemetry` | `telemetry` | pino shaped logger, OTLP logs and metrics |
| `packages/core/shared` | `backups-shared` | rules more than one client uses: connections math, features, connection types, JWT, HKDF, restic arguments and messages, redaction |
| `packages/core/yucca-api` | `yucca-api` | the API, admin and worker roles and their command-line tools |
| `packages/core/orchestrator` | `orchestrator` | the backup orchestrator, without a host |
| `packages/yucca-sdk/orchestration-native` | `orchestrator-napi` | the Node addon behind `@futo-org/backups-orchestrator-api` |
| `packages/core/desktop` | `desktop-core` | the desktop engine behind a C ABI |
| `packages/core/testbridge` | `testbridge` | runs the original TypeScript specs against the Rust components; never shipped |

## Rules

1. **Behaviour is the TypeScript's, including its defects.** An accidental 500 stays a 500. A defect found on the way goes
   into `docs/rust-core-defects.md`, never into a silent fix.
2. **One TypeScript class is one Rust component**, with the same name, methods, argument order, call order and call count.
   Rust names are the snake_case form. The specs observe all of these.
3. **No global state** and no direct clock, environment, network, process or OS access in a component. Everything goes
   through `Ctx`. Clippy's `disallowed-methods` enforces it.
4. **SQL is the text Kysely emits**, unless a query is not reachable by a spec snapshot and the change is measured to be faster
   with the same result, ordering and errors.
5. **Numbers that are JavaScript numbers in TypeScript are `f64`.** `int8` columns stay strings until the TypeScript converts them.
6. **Components never run on a detached clock.** One `setTimeout` is one `Clock::sleep`.
7. **No comments** that restate code (see `CLAUDE.md`).
8. A handler runs to completion when the client disconnects.

## Known differences

Only these are accepted. Anything else is a bug in the port.

| Difference | Reason |
|---|---|
| JavaScript stack traces in logs and telemetry | the failing code is no longer JavaScript |
| Layout of the `Query failed:` line on stderr | `util.inspect` output; the same fields are logged |
| A database connection lost inside a transaction answers 500 | Node exited with an uncaught exception |
| Lone UTF-16 surrogates are replaced by U+FFFD | Rust strings cannot hold them |
| `process.runtime.*` telemetry resource attributes | they describe the runtime |

