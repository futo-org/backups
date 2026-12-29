import net from 'node:net';

const HEADER = 5;
/** Each driver asks for the types that it does not know, the one on every new connection and the other when it needs one. */
const OWN_QUERY = /pg_catalog\.pg_(?:type|enum)\b/;

const readString = (bytes, start) => {
  const end = bytes.indexOf(0, start);
  return [bytes.toString('utf8', start, end), end + 1];
};

const readParameters = (bytes, start) => {
  let offset = start + 2 + bytes.readInt16BE(start) * 2;
  const count = bytes.readInt16BE(offset);
  offset += 2;
  return Array.from({ length: count }, () => {
    const length = bytes.readInt32BE(offset);
    offset += 4;
    if (length < 0) {
      return null;
    }
    offset += length;
    return bytes.toString('utf8', offset - length, offset);
  });
};

/** Follows what a client sends over one connection. A transaction is one entry, as is a statement outside of one. */
class Conversation {
  #pending = Buffer.alloc(0);
  #hasStarted = false;
  #prepared = new Map();
  #transaction;
  #latest;
  #closed;

  constructor(entries, onStatement) {
    this.entries = entries;
    this.onStatement = onStatement;
  }

  read(chunk) {
    this.#pending = Buffer.concat([this.#pending, chunk]);
    for (;;) {
      const start = this.#hasStarted ? 1 : 0;
      if (this.#pending.length < start + 4) {
        return;
      }
      const end = start + this.#pending.readInt32BE(start);
      if (this.#pending.length < end) {
        return;
      }
      const message = this.#pending.subarray(0, end);
      this.#pending = this.#pending.subarray(end);
      if (this.#hasStarted) {
        this.#follow(String.fromCodePoint(message[0]), message);
      }
      this.#hasStarted = true;
    }
  }

  #follow(type, message) {
    if (type === 'Q') {
      this.#record(readString(message, HEADER)[0], []);
    } else if (type === 'P') {
      const [name, next] = readString(message, HEADER);
      const [sql] = readString(message, next);
      this.#forgetRefused(sql);
      this.#prepared.set(name, sql);
    } else if (type === 'C') {
      [this.#closed] = readString(message, HEADER + 1);
    } else if (type === 'B') {
      const [name, next] = readString(message, readString(message, HEADER)[1]);
      this.#record(this.#prepared.get(name), readParameters(message, next));
    }
  }

  /** Rust closes a remembered statement that the server refused to start, and prepares it again. */
  #forgetRefused(sql) {
    if (this.#latest?.sql === sql && this.#prepared.get(this.#closed) === sql) {
      this.entries.splice(this.entries.indexOf(this.#latest.entry), 1);
      this.#latest = undefined;
    }
  }

  #record(sql, parameters) {
    this.onStatement();
    if (OWN_QUERY.test(sql)) {
      return;
    }
    const line = parameters.length > 0 ? `${sql} -- ${JSON.stringify(parameters)}` : sql;
    if (/^(begin|start transaction)/i.test(sql)) {
      this.#transaction = [];
      this.entries.push(this.#transaction);
    }
    if (this.#transaction) {
      this.#transaction.push(line);
    } else {
      this.#latest = { sql, entry: [line] };
      this.entries.push(this.#latest.entry);
    }
    if (/^(commit|rollback)$/i.test(sql.trim())) {
      this.#transaction = undefined;
    }
  }
}

/** Stands between a role and PostgreSQL and records the statements with their parameters. */
export const startStatementRecorder = async () => {
  const { POSTGRES_HOST: host, POSTGRES_PORT: port } = process.env;
  const entries = [];
  let recorded = 0;
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(port), host);
    const conversation = new Conversation(entries, () => recorded++);
    client.on('data', (chunk) => conversation.read(chunk));
    client.pipe(upstream).pipe(client);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy()).on('close', () => sockets.delete(socket));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const take = () => entries.splice(0).map((statements) => statements.join('\n'));
  const close = () => {
    sockets.forEach((socket) => socket.destroy());
    return new Promise((resolve) => server.close(resolve));
  };
  return { port: server.address().port, count: () => recorded, take, close };
};
