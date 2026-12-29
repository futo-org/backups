// supertest listens on every address and connects to 127.0.0.1. The port the system picks can already belong to another
// program that listens on 127.0.0.1 or ::1 alone, such as an ssh tunnel, which then answers the request with its own
// 404 or resets it. So a test server only gets a port that is free on both, and requests go to ::1, which programs that
// start later seldom claim.
const net = require('node:net');

const ATTEMPTS = 100;

const ownPorts = new Set();
const { listen } = net.Server.prototype;
const { connect } = net.Socket.prototype;

/** The port on which the address can be listened on, synchronously because the callers of `listen(0)` expect that. */
const claim = (address, port) => {
  const handle = net._createServerHandle(address, port, net.isIP(address));
  if (typeof handle === 'number') {
    return undefined;
  }
  const bound = {};
  const isFree = handle.listen(1) === 0 && handle.getsockname(bound) === 0;
  handle.close();
  return isFree ? bound.port : undefined;
};

const freePort = () => {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const port = claim('::1', 0);
    if (port !== undefined && claim('127.0.0.1', port) !== undefined) {
      return port;
    }
  }
  throw new Error('No port is free on both ::1 and 127.0.0.1');
};

const isAnyPort = (port) => port === 0 || port === '0';

const withFreePort = ([target, ...rest]) => {
  if (isAnyPort(target) && typeof rest[0] !== 'string') {
    return [freePort(), ...rest];
  }
  return target !== null && typeof target === 'object' && isAnyPort(target.port) && !target.host
    ? [{ ...target, port: freePort() }, ...rest]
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
