import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { commonDirectory, nest } from './values.mjs';

const requireYucca = createRequire(`${commonDirectory}../yucca-api/package.json`);
const importYucca = (name) => import(pathToFileURL(requireYucca.resolve(name)).href);
const otel = await import(`${commonDirectory}dist/otel/index.js`);
const { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } = await importYucca('@nestjs/core');
const { Kysely } = await importYucca('kysely');
const { PostgresJSDialect } = await importYucca('kysely-postgres-js');
const { default: postgres } = await importYucca('postgres');
const { LoggerRepository, LoggingExceptionFilter, LoggingInterceptor, OtelModule, WideContextRepository } = otel;
const { Body, Controller, Delete, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Post, Req, Scope } = nest;

const { requests, schema } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { POSTGRES_HOST, POSTGRES_PORT, POSTGRES_USERNAME, POSTGRES_PASSWORD, POSTGRES_DATABASE } = process.env;
const client = postgres({
  host: POSTGRES_HOST,
  port: Number(POSTGRES_PORT),
  username: POSTGRES_USERNAME,
  password: POSTGRES_PASSWORD,
  database: POSTGRES_DATABASE,
  connection: { TimeZone: 'UTC' },
  onnotice: () => {},
});
const db = new Kysely({ dialect: new PostgresJSDialect({ postgres: client }) });
const table = 'telemetry_app_items';

const constructedWith = (target, ...types) => Reflect.defineMetadata('design:paramtypes', types, target);

class TokenGuard {
  constructor(wideContext) {
    this.wideContext = wideContext;
  }

  canActivate(context) {
    const token = context.switchToHttp().getRequest().headers['x-token'];
    if (!token) {
      throw new nest.UnauthorizedException('Missing token');
    }
    this.wideContext.addContext('customerId', token);
    return true;
  }
}
Injectable({ scope: Scope.REQUEST })(TokenGuard);
constructedWith(TokenGuard, WideContextRepository);

class AppController {
  constructor(wideContext) {
    this.wideContext = wideContext;
  }
}
constructedWith(AppController, WideContextRepository);

const define = (name, decorators, parameters, handler) => {
  const { [name]: method } = {
    [name](...args) {
      return handler.apply(this, args);
    },
  };
  const { prototype } = AppController;
  Object.defineProperty(prototype, name, { value: method, configurable: true, writable: true });
  Reflect.defineMetadata(
    'design:paramtypes',
    parameters.map(() => Object),
    prototype,
    name,
  );
  parameters.forEach((decorate, index) => decorate(prototype, name, index));
  decorators.forEach((decorate) => decorate(prototype, name, Object.getOwnPropertyDescriptor(prototype, name)));
};

const insert = (executor, { id, name, price = null, size = '0', data = null }) =>
  executor.insertInto(table).values({ id, name, price, size, data }).returningAll().executeTakeFirstOrThrow();

define('list', [Get('items')], [], () => db.selectFrom(table).selectAll().orderBy('name').execute());
define('get', [Get('items/:id')], [Param('id', ParseUUIDPipe)], async function (id) {
  this.wideContext.addContext('repositoryId', id);
  const item = await db.selectFrom(table).selectAll().where('id', '=', id).executeTakeFirst();
  if (!item) {
    throw new nest.NotFoundException('Item not found');
  }
  return item;
});
define('create', [Post('items')], [Body()], (body) => insert(db, body));
define('replaceAll', [Post('items/replace'), HttpCode(200)], [Body()], (items) =>
  db.transaction().execute(async (transaction) => {
    await transaction.deleteFrom(table).execute();
    for (const item of items) {
      await insert(transaction, item);
    }
  }),
);
define('remove', [Delete('items/:id'), HttpCode(204)], [Param('id')], async (id) => {
  await db.deleteFrom(table).where('id', '=', id).execute();
});
define('echo', [Post('echo'), HttpCode(200)], [Req()], ({ headers: { host, ...headers }, body }) => ({
  isLocal: host.startsWith('127.0.0.1:'),
  headers,
  body,
}));
define('relay', [Post('relay')], [Req()], async ({ headers, body }) => {
  const response = await fetch(`http://${headers.host}/api/echo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Token': 'relay' },
    body: JSON.stringify(body),
  });
  return { status: response.status, type: response.headers.get('content-type'), answer: await response.json() };
});
define('refused', [Get('refused')], [], async () => {
  await fetch('http://127.0.0.1:2/');
});
define('cause', [Get('cause')], [], function () {
  this.wideContext.setErrorCause('the disk is full');
  throw new Error('Could not save', { cause: new TypeError('No space') });
});
define('slow', [Get('slow')], [], () => sleep(520, { ok: true }));
define('environment', [Get('environment')], [], () => ({
  region: process.env.APP_REGION,
  absent: process.env.APP_ABSENT ?? null,
}));
Controller()(AppController);

class AppModule {}
Module({
  imports: [OtelModule],
  controllers: [AppController],
  providers: [
    LoggerRepository,
    WideContextRepository,
    { provide: APP_GUARD, useClass: TokenGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_FILTER, useClass: LoggingExceptionFilter },
  ],
})(AppModule);

for (const statement of schema) {
  await client.unsafe(statement);
}
const app = await NestFactory.create(AppModule, { logger: ['error'] });
app.setGlobalPrefix('/api');
await app.listen(0, '127.0.0.1');
const { port } = app.getHttpServer().address();

const responses = [];
for (const { method, path, headers, body } of requests) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body });
  responses.push({
    status: response.status,
    statusText: response.statusText,
    headers: [...response.headers].filter(([name]) => name !== 'date'),
    body: await response.text(),
  });
}
writeFileSync(`${process.argv[2]}.responses`, JSON.stringify(responses));
await app.close();
await client.end();
await otel.shutdownOtel();
