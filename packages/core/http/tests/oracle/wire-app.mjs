import { utimesSync, writeFileSync } from 'node:fs';
import { importFrom, loadFrom, roots } from './apps.mjs';

const nest = await importFrom(roots.yucca, '@nestjs/common');
const { APP_GUARD, APP_INTERCEPTOR, NestFactory } = await importFrom(roots.yucca, '@nestjs/core');
const { parse } = await importFrom(roots.yucca, 'cookie');
const { requestIp } = await loadFrom(roots.yucca, 'utils/request.js');
const { concat, map, NEVER, of, take, tap, throwError, timer } = await importFrom(roots.yucca, 'rxjs');

export const LOG = Array.from({ length: 1000 }, (_, line) => `{"line":${line}}\n`).join('');

export const prepareFiles = (directory) => {
  writeFileSync(`${directory}/log.jsonl`, LOG);
  utimesSync(`${directory}/log.jsonl`, 1_700_000_000, 1_700_000_000.1236);
  writeFileSync(`${directory}/empty.jsonl`, '');
  utimesSync(`${directory}/empty.jsonl`, 1_700_000_000, 1_700_000_001);
};

const exceptions = {
  'bad-request': () => new nest.BadRequestException('m'),
  'bad-request-default': () => new nest.BadRequestException(),
  'bad-request-empty': () => new nest.BadRequestException(''),
  'bad-request-list': () => new nest.BadRequestException(['a: b', 'c']),
  'bad-request-object': () =>
    new nest.BadRequestException({ statusCode: 400, message: 'Validation failed', errors: [{ é: 1 }] }),
  'object-without-status': () => new nest.BadRequestException({ reason: 'x' }),
  unauthorized: () => new nest.UnauthorizedException(),
  'unauthorized-message': () => new nest.UnauthorizedException('Invalid access token'),
  forbidden: () => new nest.ForbiddenException('f'),
  'not-found': () => new nest.NotFoundException('n'),
  conflict: () => new nest.ConflictException('c'),
  gone: () => new nest.GoneException('g'),
  'payload-too-large': () => new nest.PayloadTooLargeException('p'),
  internal: () => new nest.InternalServerErrorException('i'),
  'not-implemented': () => new nest.NotImplementedException('i'),
  'bad-gateway': () => new nest.BadGatewayException('g'),
  unavailable: () => new nest.ServiceUnavailableException('s'),
  'text-body': () => new nest.HttpException('teapot', 418),
  'list-body': () => new nest.HttpException([1, 2], 422),
  error: () => new Error('secret'),
  'type-error': () => new TypeError('secret'),
  upstream: () => Object.assign(new Error('secret'), { status: 418 }),
  'http-errors': () => Object.assign(new Error('visible'), { status: 409, statusCode: 409, expose: true }),
};

const returns = {
  nothing: undefined,
  null: null,
  text: 'hé <b>',
  'empty-text': '',
  number: 5,
  float: 1e21,
  true: true,
  false: false,
  list: [1, 'a', null],
  'empty-list': [],
  date: new Date(0),
  object: { a: undefined, b: NaN, c: new Date(0), d: 1e21, e: -0, f: 0.1 + 0.2, 2: 'two', 1: 'one', g: '<é😀\u2028>' },
  'empty-object': {},
};

const echo = ({ method, originalUrl, path, params, query, body, rawBody, headers }) => ({
  method,
  url: originalUrl,
  path,
  params,
  query,
  body: body === undefined ? 'undefined' : body,
  rawBody: rawBody ? rawBody.toString('hex').slice(0, 64) + rawBody.length : null,
  contentType: headers['content-type'],
  accept: headers.accept,
  custom: headers['x-custom'],
});

class WireController {}
class OrderController {}

const define = (controller, name, decorators, parameters, handler) => {
  const { [name]: method } = { [name]: (...args) => handler(...args) };
  Object.defineProperty(controller.prototype, name, { value: method, configurable: true, writable: true });
  Reflect.defineMetadata(
    'design:paramtypes',
    parameters.map(() => Object),
    controller.prototype,
    name,
  );
  parameters.forEach((decorate, index) => decorate(controller.prototype, name, index));
  for (const decorate of decorators) {
    decorate(controller.prototype, name, Object.getOwnPropertyDescriptor(controller.prototype, name));
  }
};

const { Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res, Sse } = nest;
const response = () => Res({ passthrough: true });

export const createApp = async (directory) => {
  const wire = (...args) => define(WireController, ...args);

  for (const [name, create] of Object.entries(exceptions)) {
    wire(`throw ${name}`, [Get(`throw/${name}`)], [], () => {
      throw create();
    });
  }
  for (const [name, value] of Object.entries(returns)) {
    wire(`return ${name}`, [Get(`return/${name}`)], [], () => value);
    wire(`post ${name}`, [Post(`return/${name}`)], [], () => value);
  }
  wire('noContent', [Delete('no-content'), HttpCode(204)], [], () => undefined);
  wire('noContentValue', [Delete('no-content-value'), HttpCode(204)], [], () => ({ ok: true }));
  wire('accepted', [Post('accepted'), HttpCode(202)], [], () => ({ ok: true }));
  wire('echo', [Get('echo')], [Req()], echo);
  wire('postEcho', [Post('echo'), HttpCode(200)], [Req()], echo);
  wire('postBody', [Post('echo-body'), HttpCode(200)], [Req()], ({ body }) => body);
  wire('echoParameters', [Get('echo/:first/and/:second')], [Req()], echo);
  wire('putEcho', [Put('echo/:first')], [Req()], echo);
  wire('patchEcho', [Patch('echo/:other')], [Req()], echo);
  wire('late', [Get('echo/literal')], [], () => 'shadowed only for other methods');
  wire('uuid', [Get('uuid/:id')], [Param('id', ParseUUIDPipe)], (id) => id);
  wire('cookie', [Get('cookies')], [Req()], ({ headers }) => {
    const { a = null, c = null, e = null } = parse(headers.cookie ?? '');
    return { header: headers.cookie ?? null, a, c, e };
  });
  wire('ip', [Get('ip')], [Req()], (request) => ({ ip: request.ip, client: requestIp(request) }));
  wire('static', [Get('static'), Header('Access-Control-Allow-Origin', '*')], [], () => ({ ok: true }));
  wire('staticFailure', [Get('static-failure'), Header('Access-Control-Allow-Origin', '*')], [], () => {
    throw new nest.BadRequestException('late');
  });
  wire('typed', [Get('typed'), Header('Content-Type', 'text/plain')], [], () => 'plain');
  wire('typedObject', [Get('typed-object'), Header('Content-Type', 'text/csv; header=present')], [], () => ({ a: 1 }));
  wire('typedFailure', [Get('typed-failure'), Header('Content-Type', 'text/csv')], [], () => {
    throw new nest.BadRequestException('late');
  });
  wire('typedFailureObject', [Get('typed-failure-object'), Header('Content-Type', 'text/csv')], [], () => {
    throw new nest.BadRequestException({ reason: 'x' });
  });
  wire('status', [Get('status')], [response()], (res) => {
    res.status(203);
    return { ok: true };
  });
  wire('setCookies', [Get('set-cookies')], [response()], (res) => {
    res.cookie('plain', 'a b;c,d"é');
    res.cookie('strict', '1', { httpOnly: true, sameSite: 'strict' });
    res.cookie('none', '', { secure: true, sameSite: 'none', path: '/api' });
    const { now } = Date;
    Date.now = () => 1_700_000_000_123;
    res.cookie('timed', 'x', { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600_000 });
    res.cookie('short', 'x', { maxAge: 1500.7 });
    Date.now = now;
    res.clearCookie('gone');
    return { ok: true };
  });
  wire('cookiesThenThrow', [Get('cookies-then-throw')], [response()], (res) => {
    res.cookie('kept', '1', { httpOnly: true, secure: true, sameSite: 'lax' });
    res.setHeader('X-Kept', 'yes');
    throw new nest.UnauthorizedException('no');
  });
  wire('cookiesThenRedirect', [Get('cookies-then-redirect')], [Res()], (res) => {
    res.cookie('kept', '1');
    res.redirect('/dashboard');
  });
  wire('redirect', [Get('redirect')], [Req(), Res()], ({ query }, res) => res.redirect(query.to));
  wire('redirectPermanently', [Get('redirect-permanently')], [Req(), Res()], ({ query }, res) =>
    res.redirect(301, query.to),
  );
  wire('conditional', [Get('conditional')], [response()], (res) => {
    res.setHeader('Last-Modified', 'Tue, 14 Nov 2023 22:13:20 GMT');
    return { ok: true };
  });
  wire('ownTag', [Get('own-tag')], [response()], (res) => {
    res.setHeader('ETag', '"mine"');
    return { ok: true };
  });
  wire('buffer', [Get('buffer')], [Res()], (res) => res.send(Buffer.from([0, 1, 2, 255])));
  wire('typedBuffer', [Get('typed-buffer')], [Res()], (res) => {
    res.type('image/png');
    res.send(Buffer.from([0, 1, 2, 255]));
  });
  wire('large', [Get('large')], [], () => ({ text: 'é'.repeat(200_000) }));
  wire('slow', [Get('slow')], [], () => new Promise((resolve) => setTimeout(() => resolve('slow'), 60)));

  const download = (name, path, filename) =>
    wire(`download ${name}`, [Get(`download/${name}`)], [Res()], (res) => {
      res.download(path, filename, { dotfiles: 'allow', headers: { 'Content-Type': 'application/jsonl' } });
    });
  download('log', `${directory}/log.jsonl`, 'run 1.jsonl');
  download('empty', `${directory}/empty.jsonl`, 'empty.jsonl');
  download('unicode', `${directory}/log.jsonl`, 'dir/é "x" €😀%41\\.jsonl');
  download('missing', '/nonexistent-wire-fixture/log.jsonl', 'x.jsonl');
  download('directory', directory, 'x.jsonl');

  const failure = () => throwError(() => new nest.BadRequestException('late'));
  wire('sse', [Sse('sse')], [], () =>
    timer(0, 20).pipe(
      take(3),
      map((i) => ({ data: { i } })),
    ),
  );
  wire('sseFields', [Sse('sse-fields')], [], () =>
    of(
      { data: 'a\nb\r\nc\rd', type: 'kind\n', id: 'x\ry', retry: 1500 },
      { data: '', type: '' },
      { data: null },
      { data: [1, { a: 'é' }] },
    ),
  );
  wire('sseEmpty', [Sse('sse-empty')], [], () => of());
  wire('sseSilent', [Sse('sse-silent')], [], () => NEVER);
  wire('sseFails', [Sse('sse-fails')], [], failure);
  wire('sseThrows', [Sse('sse-throws')], [], () => {
    throw new nest.ForbiddenException('early');
  });
  wire('sseFailsLater', [Sse('sse-fails-later')], [], () =>
    concat(timer(30).pipe(map(() => ({ data: 'one' }))), failure()),
  );
  wire('sseCookie', [Sse('sse-cookie')], [response()], (res) => {
    res.cookie('kept', '1');
    return of({ data: 'x' });
  });

  nest.Controller('/wire')(WireController);

  define(
    OrderController,
    'order',
    [Get(':step'), Header('X-Static', 'yes')],
    [
      Param('step', {
        transform(value) {
          if (value === 'pipe') {
            throw new nest.BadRequestException('pipe');
          }
          return value;
        },
      }),
      response(),
    ],
    (step, res) => {
      if (step === 'handler') {
        throw new nest.BadRequestException('handler');
      }
      return { step, trail: res.getHeader('X-Trail') };
    },
  );
  nest.Controller('/order')(OrderController);

  const isOrder = (request) => request.path.startsWith('/api/order');
  const trail = (res, step) => res.setHeader('X-Trail', `${res.getHeader('X-Trail') ?? ''}${step};`);
  const guard = {
    canActivate(context) {
      const [request, res] = context.getArgs();
      if (!isOrder(request)) {
        return true;
      }
      trail(res, 'guard');
      if (request.query.reject === 'guard') {
        throw new nest.UnauthorizedException('guard');
      }
      return true;
    },
  };
  const interceptor = {
    intercept(context, next) {
      const [request, res] = context.getArgs();
      if (!isOrder(request)) {
        return next.handle();
      }
      trail(res, `interceptor ${res.statusCode} ${res.getHeader('X-Static')}`);
      if (request.query.reject === 'interceptor') {
        throw new nest.ForbiddenException('interceptor');
      }
      return next.handle().pipe(tap(() => trail(res, 'after')));
    },
  };

  class WireModule {}
  nest.Module({
    controllers: [WireController, OrderController],
    providers: [
      { provide: APP_GUARD, useValue: guard },
      { provide: APP_INTERCEPTOR, useValue: interceptor },
    ],
  })(WireModule);
  const app = await NestFactory.create(WireModule, { rawBody: true, logger: false });
  app.setGlobalPrefix('/api');
  app.getHttpAdapter().get('/api/spec.json', (_, res) => {
    res.type('.json');
    res.send('{"openapi":"3.0.0"}');
  });
  return app;
};

export const createWorker = () => {
  class WorkerModule {}
  nest.Module({})(WorkerModule);
  return NestFactory.create(WorkerModule, { logger: false });
};
