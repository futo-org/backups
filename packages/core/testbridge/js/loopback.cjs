// supertest listens on every address and connects to 127.0.0.1. The port the system picks can already belong to another
// program on 127.0.0.1 alone, which then answers the request with its own 404 or resets it. Programs seldom claim ::1.
const net = require('node:net');

const ownPorts = new Set();
const { listen } = net.Server.prototype;
const { connect } = net.Socket.prototype;

net.Server.prototype.listen = function (...parameters) {
  const server = listen.apply(this, parameters);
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
