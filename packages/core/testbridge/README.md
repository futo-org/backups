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
node packages/core/testbridge/js/run.mjs --suite integration-http test/session # the same specs, answered by the Rust HTTP stack
node packages/core/testbridge/js/run.mjs --suite http                        # requests to both applications, needs postgres
node packages/core/testbridge/js/run.mjs --suite roles                       # commands, start-up, signals and the worker, needs postgres
node packages/core/testbridge/js/run.mjs --suite sql                         # statements, TypeScript against Rust
node packages/core/testbridge/js/run.mjs --suite services                    # random mocks and captured requests, TypeScript against Rust
node packages/core/testbridge/js/run.mjs --suite postgres                    # results, errors and tables in two real databases, needs postgres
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
| `--sabotage "GET /api/sessions"` | the same for a route, in `integration-http` |
| `--no-build` | reuse the last build |

Other arguments go to Jest as path patterns. The yucca-api suites need the environment of
`packages/yucca-api/.mise/tasks/env`. Integration servers only get ports that are free on `127.0.0.1` and `::1`, and
requests go to `::1` (`js/loopback.cjs`), because another program can own the same port and answer in place of the
test server. `ORACLE_ROOT` names the checkout that holds the original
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
2. Add its path to `components!` in `src/registry.rs`; a class that shares its name with one of another role goes there,
   and in the manifest, as `"admin.SessionService"`. Module functions carry `#[js_function]` and
   go in `modules!` as `"name" => path => [function],`. A function that is generic in Rust gets an
   adapter in `src/registry/adapters.rs`.
3. Add `"src/….ts": "ClassName"` to `redirects` in `js/manifest.json` (an array for several).
4. Run its spec, then break the Rust on purpose and check that the spec fails.
5. For a repository, add a spec with a case per method to `tests/sql/`. The original specs do not notice a
   wrong `order by`; this suite does. Add its calls to `tests/postgres/`, which also compares constraint errors,
   stored rows and statements that escape their transaction. For a service, add a scenario to `tests/services/`:
   `compareServices` of `harness.mjs` calls every method with the same random mocks, and the one of `js/services.mjs`
   runs scenarios that call several methods, with failing calls and a moving clock. Add the calls to the program of
   `tests/postgres/api.spec.mjs` (user-facing services) or `tests/postgres/services.spec.mjs` (the rest) too, which
   run the services on their repositories and compare every table;
   `SERVICE_PROGRAMS` sets how many random programs it tries. Some steps run while a trigger makes a write fail, and
   `RACES` lists the calls that compete for the same rows; `RACE_ROUNDS` sets how often each of them runs.
   `tests/services/hostile.spec.mjs` sends mangled tokens, cookies, state and text, `HOSTILE_ROUNDS` times each.
   `js/randomRows.mjs` answers statements with random rows, and `js/capture.mjs` records what a class sends to an
   external server.

Under the bridge SQL and `fetch` normally run in JavaScript. To cover what production uses instead, give a repository
the name of a database in place of the Kysely instance: it then connects with the Rust client. While the environment
has `TESTBRIDGE_NATIVE_HTTP`, requests go through `host::NativeHttp`, which then refuses every host but this machine.

Method options, `#[js(…)]`: `name = "…"`, `skip`, `static`, `get`, `set`, `observable` (an
`AsyncIter` becomes an Observable), `null` (a `None` result is `null`, not `undefined`). On a
parameter: `optional` (a trailing `None`, or an object of options without any, is left out of the call), `null`. For an overloaded TypeScript method, give
several Rust methods the same `name`; a call from JavaScript picks the one with that number of parameters.

A spec that needs a fixed date calls `stopDate` of `js/clock.mjs`: Jest ignores `toFake`, and faking every timer
stops the database and HTTP clients.

Field options, `#[model(…)]`: `rename = "…"`, `optional` (`None` leaves the key out), `undefined`
(`None` is `undefined`), `rest`, `flatten` (the fields of another model, `{ ...row, status }`). On the type: `rename_all`, `tag`, `bridge` (only exists in tests).

## Port a DTO

`#[derive(Model, Zod)]` on a struct with the name of the TypeScript class gives `T::schema()` and, through `ZodDto`,
`T::validate(body)`, `value.serialize()` and `T::dto()` for the OpenAPI document. Fields take the schema of their type;
`#[zod(.min(1))]` continues it, `#[zod(uuid())]` replaces it and `#[zod(skip)]` leaves the field out. On the type:
`unnamed`, `id = "…"`, `strict`, `codec` and `schema = …`. `T::dto()` also serializes a row that is not a `T`, which
drops the columns the DTO does not have, as `ZodSerializerDto` does.

Add the class to `dtos!` in `src/registry/dtos.rs`. `packages/core/yucca-api/tests/bridge/dto.spec.mjs` then compares
validation, serialization, error bodies and the OpenAPI document with zod for random and hostile input.

## Port a controller

Write it as `docs/rust-core.md` describes. Two suites then compare it, without a change to the harness.

**`integration-http`** runs the original integration specs. `js/realApp.mjs` gives every Nest test application a Rust one
that has the components of its container, so it uses the overridden providers, mocks and spies of the spec.
`getHttpServer()` stays the server of Nest, but passes a request on when its route is ported or when nobody has the
route. The report lists which routes each side answered, and a finished role leaves none to Nest. With `--no-redirects`
the Rust HTTP stack runs on the TypeScript services.

**`http`** starts the TypeScript and the Rust role as processes, each with its own database, identity provider, mailbox
and telemetry receiver:

```js
twins = await openTwins('api', { seed: seedAccounts });
const answer = await twins.compare({ path: '/api/sessions', method: 'DELETE', headers, body });
expect(answer.status).toBe(200);
```

`compare` fails on any difference in the status line, the headers except `Date`, the body, the statements and their
parameters, the tables, outgoing requests, mails, stderr or logs. Ids and times that each side makes are matched
with each other. It returns the answer of the original, so also expect a status, or both may fail for a reason the
request did not intend. Write a list of requests as in `tests/http/session.spec.mjs`: every status the route can give, a
missing and a wrong sign-in, malformed parameters and bodies, `HEAD`, a state that an earlier request left behind, and a
broken column (`breakColumn`) for a 500 in the guard and in the handler.

| Option of `openTwins` | |
|---|---|
| `env`, `files` | settings, and files in the directory the role runs in |
| `seed` | fills a database; it runs once for each side |
| `services` | answers for external hosts, such as `{ 'https://api.stripe.com': (request, body, response) => … }`; each request to them is compared |
| `clock` | the time stands still at this one, until `setClock` of each of `twins.roles` moves it |
| `hasTelemetry` | also compares the exported logs and metrics |
| `quietMs` | how long nothing may happen before the effects of a request count as complete |

A function in place of a request makes a different one for each side, for example with the token of its identity provider.
`{ except: ['errors'] }` leaves out one kind of effect; say why the versions differ there. `expectSameEffects()` compares
what happened without a request, such as the jobs of the worker.

With `services` or `clock` the Rust side is `packages/core/yucca-api/examples/staged.rs` and the original loads
`js/stage.mjs`, which only redirect hosts and set the clock. Otherwise the tests run the binary that is deployed.
`compareCommand` of `js/commands.mjs` compares the output, exit code, files and tables of a command, or of a role that
cannot start.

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
- A symbol or a promise that a mock gives in place of a string or URL passes through Rust unchanged.
- An error thrown by JavaScript comes back as the same object until a `with_*` call changes it. A Rust error
  becomes the class named by `Error::class()`, looked up in Nest, Kysely and the `errors` entries of the
  manifest (files, or package names; `stripe#default.errors` looks inside an export). `Error::code()` holds string codes only; every other own property is in
  `fields()`. Use `is_instance_of` where TypeScript uses `instanceof`; `is` compares the exact class.
- A class instance reaches a `JsValue` as an opaque reference. Take a `JsObject` or a model to read it.
- A closure crosses as `Callback` (async) or `SyncCallback`, a generator as `AsyncIter`.
- `Db` wraps the Kysely instance or transaction that the spec supplies.

## Limits

- A spy on the prototype of a class that is registered under a longer name, such as `admin.SessionService`, does not reach
  Rust. Spy on the instance.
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
