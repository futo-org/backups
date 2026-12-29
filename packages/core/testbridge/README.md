# testbridge

Runs the original, unmodified Jest specs against the Rust core. The resolver swaps an original
`.ts` module for a generated shim whose classes call Rust; everything else (mocks, Nest, Kysely,
fake timers) stays JavaScript.

## Run it

From the repository root, with `mise exec --` in front if node is not on the PATH:

```bash
node packages/core/testbridge/js/run.mjs services/api/session.service.spec   # one spec
node packages/core/testbridge/js/run.mjs                                     # the yucca-api unit suite
node packages/core/testbridge/js/run.mjs --suite integration test/session    # needs postgres and mock-oidc
node packages/core/testbridge/js/run.mjs --suite sql                         # statements, TypeScript against Rust
node packages/core/testbridge/js/run.mjs --suite services                    # random mocks and captured requests, TypeScript against Rust
node packages/core/testbridge/js/run.mjs --suite postgres                    # random programs on two real databases, needs postgres
node packages/core/testbridge/js/run.mjs --suite base                        # settings, utils, enums and rows, TypeScript against Rust
node packages/core/testbridge/js/run.mjs --package packages/yucca-sdk/orchestration-api
node packages/core/testbridge/js/run.mjs --package packages/core/testbridge/tests/probe --features probe
```

| Option | Effect |
|---|---|
| `--only A,B` | redirect only these classes |
| `--except A,B` | redirect everything but these classes; use it while a class is partly ported |
| `--no-redirects` | run the TypeScript, for a baseline |
| `--sabotage Class.method` | make that method throw when JavaScript calls it, to see which tests depend on it |
| `--no-build` | reuse the last addon |

Other arguments go to Jest as path patterns. The yucca-api suites need the environment of
`packages/yucca-api/.mise/tasks/env`. Integration requests go to `::1` (`js/loopback.cjs`), because another
program can own the same port on `127.0.0.1` and answer in place of the test server. `ORACLE_ROOT` names the checkout that holds the original
sources (default: this repository); it needs its `node_modules`.

After the run, each spec file lists what was `redirected`, what JavaScript `called`, and what is
`missing` in Rust. A spec that called nothing only tested TypeScript.

## Port a class

1. Write the class in its crate:

   ```rust
   #[component]
   pub struct SessionService {
       sessions: SessionRepository,
   }

   #[component]
   impl SessionService {
       pub fn new(sessions: SessionRepository) -> Self {
           Self { sessions }
       }

       pub async fn list(&self, auth: &AuthDto) -> Result<UserSessionListResponse> { … }
   }
   ```

   `new` takes the arguments of the TypeScript constructor in the same order; a `Ctx` parameter
   is injected. Methods are matched by camelCase name. `self.list()` honours spies like
   `this.list()`, so call public methods through `self`.
2. Add its path to `components!` in `src/registry.rs`. Module functions carry `#[js_function]` and
   go in `modules!` as `"name" => path => [function],`. A function that is generic in Rust gets an
   adapter in `src/registry/adapters.rs`.
3. Add `"src/….ts": "ClassName"` to `redirects` in `js/manifest.json` (an array for several).
4. Run its spec, then break the Rust on purpose and check that the spec fails.
5. For a repository, add a spec with a case per method to `tests/sql/`. The original specs do not notice a
   wrong `order by`; this suite does. Add its calls to a random program in `tests/postgres/`, which also compares
   constraint errors and stored rows. For a service, add a scenario to `tests/services/`. `js/randomRows.mjs`
   answers statements with random rows, and `js/capture.mjs` records what a class sends to an external server.

Under the bridge SQL and `fetch` normally run in JavaScript. To cover what production uses instead, give a repository
the name of a database in place of the Kysely instance: it then connects with the Rust client. While the environment
has `TESTBRIDGE_NATIVE_HTTP`, requests go through `host::NativeHttp`.

A repository that exposes its connection as `#[js(get)] pub fn db(&self) -> Db` can be registered before it is
complete: its other methods run the TypeScript on that connection, and the report still calls them `missing`.

Method options, `#[js(…)]`: `name = "…"`, `skip`, `static`, `get`, `set`, `observable` (an
`AsyncIter` becomes an Observable), `null` (a `None` result is `null`, not `undefined`). On a
parameter: `optional` (a trailing `None` is left out of the call), `null`. For an overloaded TypeScript method, give
several Rust methods the same `name`; a call from JavaScript picks the one with that number of parameters.

A spec that needs a fixed date calls `stopDate` of `js/clock.mjs`: Jest ignores `toFake`, and faking every timer
stops the database and HTTP clients.

Field options, `#[model(…)]`: `rename = "…"`, `optional` (`None` leaves the key out), `undefined`
(`None` is `undefined`), `rest`. On the type: `rename_all`, `tag`, `bridge` (only exists in tests).

## Codec rules

- `Option` is `T | null` in a field and `T | undefined` in a signature. `Maybe<T>` tells absent,
  undefined, null and a value apart.
- Objects keep their identity while unchanged: a `JsValue`, or a model in `Foreign<T>`, goes back as
  the same JavaScript object. Any mutation makes it a new one. Dates and Buffers are always copies.
- Mock rows may be partial. A missing field decodes to a placeholder that encodes back to
  `undefined`; a missing string also formats as `undefined`.
- Add `#[model(rest)] rest: Rest` where TypeScript spreads a row. It carries the properties of a mock that
  Rust does not know. Use `rest.without(&["kind"])` for a field that is computed.
- Rows from a database follow the production rule instead: a column the struct does not declare is
  dropped, and a declared column the query did not return is an error, unless its field is a `Maybe`.
- An error thrown by JavaScript comes back as the same object until a `with_*` call changes it. A Rust error
  becomes the class named by `Error::class()`, looked up in Nest, Kysely and the `errors` entries of the
  manifest (files, or package names; `stripe#default.errors` looks inside an export). `Error::code()` holds string codes only; every other own property is in
  `fields()`. Use `is_instance_of` where TypeScript uses `instanceof`; `is` compares the exact class.
- A class instance reaches a `JsValue` as an opaque reference. Take a `JsObject` or a model to read it.
- A closure crosses as `Callback` (async) or `SyncCallback`, a generator as `AsyncIter`.
- `Db` wraps the Kysely instance or transaction that the spec supplies.

## Limits

- A missing number formats as `NaN`, and a missing boolean, integer or enum looks like `false`, `0` or
  the first variant. Use `Option` or `Rest` where a spec depends on it.
- The `sql` suite tells a number from the same number as text, so bind what the TypeScript binds.
- Mocks that only implement fluent query builder verbs do not work: Rust sends SQL text.
- Timers are always unref'd, and worlds live until the Jest worker exits. A `for await` in
  Rust does not wait for the `return()` of a JavaScript iterator.
- The spec `keeps the later of two overlapping invoice refreshes` fails, with or without Rust, when both
  refreshes save in the same millisecond.
- Cargo unifies features: building this crate together with a production binary compiles the bridge
  into both. Build release binaries with `-p`.
