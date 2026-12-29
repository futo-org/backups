// supertest listens on every address and connects to 127.0.0.1. The port the system picks can already belong to another
// program that listens on 127.0.0.1 or ::1 alone, such as an ssh tunnel, which then answers the request with its own
// 404 or resets it. So a test server only gets a port that is free on both, and requests go to ::1, which programs that
// start later seldom claim.
const net = require('node:net');

const ATTEMPTS = 100;

const ownPorts = new Set();
const { listen } = net.Server.prototype;
const { connect } = net.Socket.prototype;

const bind = (address, port) => {
  const handle = net._createServerHandle(address, port, net.isIP(address));
  return typeof handle === 'number' ? undefined : handle;
};

const portOf = (handle) => {
  const bound = {};
  handle.getsockname(bound);
  return bound.port;
};

const isFree = (address, port) => {
  const handle = bind(address, port);
  const canListen = handle?.listen(1) === 0;
  handle?.close();
  return canListen;
};

/** Already bound, so that no other program can take the port before the server listens on it. */
const bindFreePort = () => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const handle = bind('::', 0);
    if (handle && ['::1', '127.0.0.1'].every((address) => isFree(address, portOf(handle)))) {
      return handle;
    }
    handle?.close();
  }
  throw new Error('No port is free on both ::1 and 127.0.0.1');
};

const isAnyPort = (port) => port === 0 || port === '0';

const withFreePort = ([target, ...rest]) => {
  if (isAnyPort(target) && typeof rest[0] !== 'string') {
    return [bindFreePort(), ...rest];
  }
  return target !== null && typeof target === 'object' && isAnyPort(target.port) && !target.host
    ? [{ ...target, handle: bindFreePort() }, ...rest]
    : [target, ...rest];
};

net.Server.prototype.listen = function (...parameters) {
  const server = listen.apply(this, parameters.length > 0 ? withFreePort(parameters) : parameters);
  const address = server.address();
  if (address?.address === '::') {
    ownPorts.add(address.port);
    server.once('close', () => ownPorts.delete(address.port));
  }
  return server;
};

net.Socket.prototype.connect = function (...parameters) {
  const options = Array.isArray(parameters[0]) ? parameters[0][0] : parameters[0];
  if (options?.host === '127.0.0.1' && ownPorts.has(Number(options.port))) {
    options.host = '::1';
  }
  return connect.apply(this, parameters);
};
