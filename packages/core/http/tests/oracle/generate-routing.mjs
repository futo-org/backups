import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { controllersOf, importFrom, roots } from './apps.mjs';

const CONCURRENCY = 16;
const UUID = '44444444-4444-4444-8444-444444444444';
const nest = await importFrom(roots.yucca, '@nestjs/common');
const { NestFactory } = await importFrom(roots.yucca, '@nestjs/core');

const HANDLER_METADATA = ['path', 'method', '__httpCode__', '__headers__'];
const methodsOf = (controller) =>
  Object.getOwnPropertyNames(controller.prototype).filter(
    (name) => name !== 'constructor' && Reflect.hasMetadata('path', controller.prototype[name]),
  );

const stubOf = (controller, routes) => {
  const { [controller.name]: Stub } = { [controller.name]: class {} };
  Reflect.defineMetadata('path', Reflect.getMetadata('path', controller), Stub);
  for (const name of methodsOf(controller)) {
    const original = controller.prototype[name];
    const label = `${controller.name}.${name}`;
    const stub = ({ params }) => ({ label, params });
    Object.defineProperty(Stub.prototype, name, { value: stub, configurable: true, writable: true });
    for (const key of HANDLER_METADATA.filter((key) => Reflect.hasMetadata(key, original))) {
      Reflect.defineMetadata(key, Reflect.getMetadata(key, original), stub);
    }
    nest.Req()(Stub.prototype, name, 0);
    const base = [Reflect.getMetadata('path', controller)].flat()[0];
    const segments = ['/api', base, Reflect.getMetadata('path', original)].map((part) =>
      part.replaceAll(/^\/|\/$/g, ''),
    );
    routes.push({
      label,
      method: nest.RequestMethod[Reflect.getMetadata('method', original)],
      pattern: `/${segments.filter(Boolean).join('/')}`,
      status: Reflect.getMetadata('__httpCode__', original) ?? null,
      headers: (Reflect.getMetadata('__headers__', original) ?? []).map(({ name, value }) => [name, value]),
    });
  }
  nest.Controller(Reflect.getMetadata('path', controller))(Stub);
  return Stub;
};

const targetsOf = (routes) => {
  const literals = [
    ...new Set(routes.flatMap(({ pattern }) => pattern.split('/').filter((part) => part && !part.startsWith(':')))),
  ];
  const fill = (pattern, value) => pattern.replaceAll(/:\w+/g, value);
  const targets = new Set();
  const add = (method, target) => targets.add(`${method} ${target}`);
  for (const { method, pattern } of routes) {
    const values = pattern.includes(':') ? [UUID, 'a%20b%2Fc', '%FF', '%C3%A9+', ...literals] : [''];
    for (const value of values) {
      add(method, fill(pattern, value));
    }
    const target = fill(pattern, UUID);
    add(method, `${target}/`);
    add(method, `${target}//`);
    add(method, `${target}/extra`);
    add(method, target.toUpperCase());
    add(method, `${target}?a=/b`);
    add(method, target.slice(4));
    for (const other of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      add(other, target);
    }
  }
  return [...targets];
};

const exchange = (port, line) =>
  new Promise((resolve) => {
    const received = [];
    const socket = connect(port, '127.0.0.1');
    socket.on('data', (data) => received.push(data));
    socket.on('close', () => resolve(Buffer.concat(received).toString('latin1')));
    socket.write(`${line} HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n`);
  });

const exchangesOf = async (role) => {
  const routes = [];
  const controllers = (await controllersOf(role)).map((controller) => stubOf(controller, routes));
  class RoutingModule {}
  nest.Module({ controllers })(RoutingModule);
  const app = await NestFactory.create(RoutingModule, { logger: false });
  app.setGlobalPrefix('/api');
  await app.listen(0);
  const { port } = app.getHttpServer().address();
  const targets = targetsOf(routes);
  const exchanges = [];
  const pending = targets.entries();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (const [index, line] of pending) {
        const response = await exchange(port, line);
        exchanges[index] = [line, response.replaceAll(/\r\n(Date|ETag): [^\r]*/g, '\r\n$1: any')];
      }
    }),
  );
  await app.close();
  return { role, routes, exchanges };
};

const output = process.argv[2] ?? join(import.meta.dirname, '../fixtures/routing.jsonl.gz');
const lines = [];
for (const role of ['api', 'admin', 'orchestration']) {
  const result = await exchangesOf(role);
  lines.push(JSON.stringify(result));
  console.log(`${role}: ${result.routes.length} routes, ${result.exchanges.length} exchanges`);
}
writeFileSync(output, gzipSync(lines.join('\n'), { level: 9 }));
process.exit(0);
