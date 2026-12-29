# Rust core

The core of FUTO Backups is a Cargo workspace. `yucca-api` runs it as native binaries, Immich and the standalone
container load it through a Node addon, and the desktop apps link it through a C ABI.

## Layout

| Path | Crate | Contents |
|---|---|---|
| `packages/core/js-compat` | `js-compat` | JavaScript semantics the wire format depends on: `JsValue`, `JSON.stringify`, V8's `JSON.parse` errors, number and date formatting, UTF-16 strings, `qs`, `cron` 4.4.0, `luxon`, `zlib` errors, WHATWG URLs, collation, countries |
| `packages/core/component-macros` | `component-macros` | `#[component]`, `#[derive(Model)]`, `#[derive(Row)]`, `#[derive(Zod)]` |
| `packages/core/component` | `component` | `Ctx` and its host seams, `Error`, `Value`, the override lookup used by the test bridge |
| `packages/core/db` | `db` | `Db`, `SqlParam`, `Row`, transactions, session locks, the Kysely compatible migrator, tokio-postgres and host executors |
| `packages/core/http` | `http-server` | ordered router, body stage, schema combinators, OpenAPI output, error bodies, response headers, the Swagger UI |
| `packages/core/telemetry` | `telemetry` | pino shaped logger, OTLP logs and metrics |
| `packages/core/host` | `host` | `Ctx` on a real machine: clock, environment, `fetch` as Node's undici does it, processes, random values, tasks |
| `packages/core/emails` | `emails` | the transactional templates, campaigns, `marked` 18 and `html-to-text` 10 |
| `packages/core/shared` | `backups-shared` | rules more than one client uses: connections math, features, connection types, JWT, HKDF, restic arguments and messages, redaction |
| `packages/core/yucca-api` | `yucca-api` | the API, admin and worker roles and their command-line tools |
| `packages/core/orchestrator` | `orchestrator` | the backup orchestrator, without a host |
| `packages/yucca-sdk/orchestration-native` | `orchestrator-napi` | the Node addon behind `@futo-org/backups-orchestrator-api` |
| `packages/core/desktop` | `desktop-core` | the desktop engine behind a C ABI |
| `packages/core/testbridge` | `testbridge` | runs the original TypeScript specs against the Rust components; never shipped |

## Rules

1. **Behaviour is the TypeScript's, including its defects.** An accidental 500 stays a 500. A defect found on the way
   is reported, never silently fixed. This repository is public: a defect that is still live is not described here.
2. **One TypeScript class is one Rust component**, with the same name, methods, argument order, call order and call count.
   Rust names are the snake_case form. The specs observe all of these.
3. **No global state** and no direct clock, environment, network, process or OS access in a component. Everything goes
   through `Ctx`. Clippy's `disallowed-methods` (`packages/core/clippy.toml`) enforces it everywhere but in `host`,
   `telemetry`, `testbridge`, tests, and the two modules that own sockets: `db::native` and `http_server::server`.
4. **SQL is the text Kysely emits**, unless a query is not reachable by a spec snapshot and the change is measured to be faster
   with the same result, ordering and errors.
5. **Numbers that are JavaScript numbers in TypeScript are `f64`.** `int8` columns stay strings until the TypeScript converts them.
6. **Components never run on a detached clock.** One `setTimeout` is one `Clock::sleep`.
7. **No comments** that restate code (see `CLAUDE.md`).
8. A handler runs to completion when the client disconnects.

## Tests

| Command | Compares with |
|---|---|
| `cargo test` | fixtures recorded from the original |
| `cargo test -p db -p telemetry --features db/postgres-tests,telemetry/postgres-tests` | the same, on the server `POSTGRES_*` names. `telemetry/tests/app.rs` runs a whole application |
| `cargo test -p host --features host/node-tests` | the Node on the `PATH`, live |
| `node packages/core/testbridge/js/run.mjs` | the original specs, see `packages/core/testbridge/README.md` |

The scripts that record the fixtures are beside the tests, in `tests/oracle` or `tests/generate`. Record again with the
Node version in `.mise/config.toml` after changing a library they cover, and never edit a fixture by hand.

## Known differences

Only these are accepted. Anything else is a bug in the port.

| Difference | Reason |
|---|---|
| JavaScript stack traces in logs and telemetry | the failing code is no longer JavaScript |
| Layout of the `Query failed:` line on stderr | `util.inspect` output; the same fields are logged |
| A database connection lost inside a transaction, or while it holds an advisory lock, is an error of that request or job | Node exited with an uncaught exception |
| Lone UTF-16 surrogates are replaced by U+FFFD | Rust strings cannot hold them |
| `process.runtime.*` telemetry resource attributes | they describe the runtime |
| Text of TLS protocol errors; HTTP/2 pseudo-header order; byte counts in the socket details of a failed `fetch` | rustls and h2 instead of OpenSSL and nghttp2 |
| A server certificate without subject alternative names is refused | rustls does not fall back to the common name |
| `fetch` does not accept `data:` addresses | nothing in the core fetches one |
| JSON overflows the stack at a slightly different depth than in Node (4,932 levels, Node varies between 4,929 and 4,931); log records are exported down to 1,024 levels | the limit in Node is the size of its stack |
| `code` of some corrupt Brotli bodies names another block length error | another decoder; the answer to the client is the same |
| `ETag` and `Last-Modified` of the Swagger UI files are fixed | they were the time of `pnpm install` |
| A Tailwind class typed as raw HTML in an unfinished tag of a campaign stays a class | the Tailwind compiler is not part of the port |
| Table tags in an unfinished `<template>` of a campaign | parse5 ignores the template there, the standard does not |
| The nesting at which a campaign is refused | the limit in Node is the size of its stack |
| `X-Stripe-Client-User-Agent` describes this client, and a `Stripe-Notice` header is not printed | the Stripe library is not part of the port |
| Nested details of a Stripe error are plain objects | nothing looks at their class |
| A Stripe object or signed event without a field that the pinned API version guarantees, or with another type in it, is an error where the field is read | typed values cannot hold `undefined` or an invalid date |
| The `cause` of an OpenID error has no request or response object, and members of a token or device answer that nothing uses are dropped | they are neither logged nor returned |
| A stored enum value that no release has written is an error | the columns are Rust enums; they know every value ever written |
| An announcement with a stored severity that no release has written is listed first | JavaScript compares it as `NaN`, which leaves the place to its sorting algorithm |
| An invalid `Date` is an error where it is made, which can be before a statement that TypeScript still sent | `JsDate` cannot hold one; requests are validated earlier |
| `null` for a required value is a `TypeError` before any SQL, not a constraint error, and unknown keys of a campaign audience are dropped | the types cannot hold them; the DTOs refuse or strip them earlier |
| When one of several parallel reads fails, the others are cancelled; `listInviteBatches` waits for all of them before it fails | the answer is the same, and only reads run this way |
| The logged statement of a failed insert into `repositories` by staff names `userId` before `name` | the port has one column order for both callers |
| A bucket without a name in an RGW answer is called `undefined` instead of being `undefined` | it matches no repository either way |
| A connection is closed when the body of its answer is ignored | hyper cannot reuse it, undici reads the rest |
| An entry of the API token cache can expire 1 ms earlier or later | `lru-cache` reuses a clock reading for about 1 ms |
| An `email` or `name` in the userinfo of a member of staff that is not text is dropped from `GET /auth` | the DTO is typed |

Rows that a statement leaves unordered and the winner of a contended lock can differ from run to run in both versions.
