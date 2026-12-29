import { connect } from 'node:net';

/** Sends a latin1 request and reads until the server closes the connection or stays silent for `quiet` ms. */
export const exchange = (port, { request, quiet }) =>
  new Promise((resolve) => {
    const received = [];
    const socket = connect(port, '127.0.0.1');
    let timer;
    const finish = (closed) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ response: Buffer.concat(received).toString('latin1'), closed });
    };
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(false), quiet);
    };
    socket.on('data', (data) => {
      received.push(data);
      restart();
    });
    socket.on('close', () => finish(true));
    socket.on('error', () => {});
    socket.write(Buffer.from(request, 'latin1'));
    restart();
  });

export const withoutDate = (text) => text.replaceAll(/\r\nDate: [^\r]*/g, '\r\nDate: now');
