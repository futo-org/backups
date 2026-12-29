import { NestApplication } from '@nestjs/core';
import http from 'node:http';
import { record, sabotaged, serve } from './glue.mjs';

const PREFIX = '/api';
const MARKERS = { AdminOidcRepository: 'admin', OidcRepository: 'api' };

const applications = new WeakMap();

const lowerFirst = (name) => name[0].toLowerCase() + name.slice(1);

const componentsOf = (app) => {
  const components = new Map();
  for (const { providers } of app.container.getModules().values()) {
    for (const [token, { instance }] of providers) {
      if (typeof token === 'function' && instance && !components.has(token.name)) {
        components.set(token.name, instance);
      }
    }
  }
  return components;
};

const matches = (layer, path) => {
  try {
    return layer.match(path);
  } catch {
    return true;
  }
};

/** The route that Express picks, as `METHOD pattern`, or undefined when it has none. */
const findRoute = (app, { method, url }) => {
  const [path] = url.split('?', 1);
  const methods = method === 'HEAD' ? ['HEAD', 'GET'] : [method];
  for (const layer of app.getHttpAdapter().getInstance().router.stack) {
    const found = layer.route && methods.find((name) => layer.route.methods[name.toLowerCase()]);
    if (found && matches(layer, path)) {
      return `${found} ${layer.route.path}`;
    }
  }
};

const forward = (request, response, port) => {
  const { method, url, rawHeaders } = request;
  const upstream = http.request({ host: '::1', port, method, path: url, headers: rawHeaders, agent: false });
  upstream.on('response', (answer) => {
    response.writeHead(answer.statusCode, answer.statusMessage, answer.rawHeaders);
    response.flushHeaders();
    answer.on('error', () => response.destroy());
    answer.pipe(response);
  });
  upstream.on('error', () => response.destroy());
  response.on('close', () => upstream.destroy());
  request.pipe(upstream);
};

/** Rust answers what it has a route for and what nobody has; the controllers that are not ported stay with Nest. */
const mount = (app) => {
  const components = componentsOf(app);
  const marker = Object.keys(MARKERS).find((name) => components.has(name));
  if (!marker) {
    return;
  }
  if (app.config.getGlobalPrefix() !== PREFIX) {
    throw new Error(`The Rust applications only answer below ${PREFIX}`);
  }
  const named = Object.fromEntries([...components].map(([name, component]) => [lowerFirst(name), component]));
  const rust = serve(MARKERS[marker], named, app.appOptions.rawBody === true);
  const server = app.getHttpServer();
  const nest = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (request, response) => {
    const route = findRoute(app, request);
    if (route && !rust.routes.includes(route)) {
      record('left to Nest', route);
      for (const listener of nest) {
        listener.call(server, request, response);
      }
      return;
    }
    const subject = route ?? 'requests without a route';
    record('answered', subject);
    if (sabotaged.has(subject)) {
      response.writeHead(500).end();
      return;
    }
    forward(request, response, rust.port);
  });
  applications.set(app, rust);
};

const { init, close } = NestApplication.prototype;

NestApplication.prototype.init = async function () {
  const isFirst = !this.isInitialized;
  const app = await init.call(this);
  if (isFirst) {
    mount(this);
  }
  return app;
};

NestApplication.prototype.close = async function (...parameters) {
  applications.get(this)?.stop();
  applications.delete(this);
  await close.apply(this, parameters);
};
