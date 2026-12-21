import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { createInterface, Interface } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import { clientHeaders } from '../utils/clientHeaders.js';

const RESTIC_PROXY_BIN = 'restic-proxy';
const RESTIC_PROXY_READY_FD = 3;
const RESTIC_PROXY_READY_TIMEOUT_MS = 10_000;
const RESTIC_PROXY_PROGRESS_INTERVAL_MS = 1000;

type ResticProxyReady = {
  address: string;
  port: number;
  endpointsPort?: number;
};

export type ResticProxyEndpoint = {
  name: string;
  secretHash: string;
  repositoryId: string;
};

export type ResticProxyThrottle = {
  bytesPerSec: number;
  quietHours?: string;
};

export const UNTHROTTLED: ResticProxyThrottle = { bytesPerSec: 0 };

export type ResticProxyTraffic = {
  uploadedBytes: number;
  downloadedBytes: number;
};

export type TrafficCounter = () => ResticProxyTraffic | undefined;

const NO_TRAFFIC: ResticProxyTraffic = { uploadedBytes: 0, downloadedBytes: 0 };

type ResticProxyProgress = {
  type: 'progress';
  repositories?: Record<string, ResticProxyTraffic> | null;
};

export class ResticProxy {
  private repositories?: Record<string, ResticProxyTraffic>;

  private constructor(
    readonly address: string,
    readonly port: number,
    readonly endpointsPort: number | undefined,
    readonly process: ChildProcess,
    private readonly control: Writable,
  ) {}

  static async isAvailable(): Promise<boolean> {
    for (const directory of (process.env.PATH ?? '').split(delimiter)) {
      try {
        await access(join(directory, RESTIC_PROXY_BIN), constants.X_OK);
        return true;
      } catch {
        continue;
      }
    }

    return false;
  }

  static async create(apiUrl: string, throttle: ResticProxyThrottle, endpointsListen?: string): Promise<ResticProxy> {
    const child = spawn(RESTIC_PROXY_BIN, {
      env: {
        ...process.env,
        RESTIC_PROXY_API_URL: apiUrl,
        RESTIC_PROXY_PORT: '0',
        RESTIC_PROXY_READY_FD: String(RESTIC_PROXY_READY_FD),
        RESTIC_PROXY_PROGRESS_INTERVAL_MS: String(RESTIC_PROXY_PROGRESS_INTERVAL_MS),
        RESTIC_PROXY_THROTTLE_BYTES_PER_SEC: String(throttle.bytesPerSec),
        RESTIC_PROXY_THROTTLE_QUIET_HOURS: throttle.quietHours ?? '',
        RESTIC_PROXY_ENDPOINTS_LISTEN: endpointsListen ?? '',
        RESTIC_PROXY_HEADERS: Object.entries(clientHeaders())
          .map(([name, value]) => `${name}:${value}`)
          .join(','),
      },
      stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
      // Keeps a signal to node's process group (docker stop, Ctrl-C) from taking the proxy away from a restic that is
      // still saving its progress; the proxy exits once node closes the control channel.
      detached: true,
    });

    const lines = createInterface({ input: child.stdio[RESTIC_PROXY_READY_FD] as Readable });
    try {
      const { address, port, endpointsPort } = await readReady(child, lines);
      const proxy = new ResticProxy(
        address,
        port,
        endpointsPort,
        child,
        child.stdio[RESTIC_PROXY_READY_FD] as Writable,
      );
      lines.on('line', (line) => proxy.onMessage(line));
      return proxy;
    } catch (error) {
      lines.close();
      child.kill();
      throw error;
    }
  }

  getTraffic(repositoryId: string): ResticProxyTraffic | undefined {
    return this.repositories && (this.repositories[repositoryId] ?? NO_TRAFFIC);
  }

  private onMessage(line: string) {
    let message: ResticProxyProgress;
    try {
      message = JSON.parse(line) as ResticProxyProgress;
    } catch {
      return;
    }

    if (message.type === 'progress' && message.repositories) {
      this.repositories = message.repositories;
    }
  }

  createUrl(repositoryId: string, accessToken: string) {
    return `rest:http://${repositoryId}:${accessToken}@${this.address}`;
  }

  throttle({ bytesPerSec, quietHours }: ResticProxyThrottle) {
    const control = { type: 'throttle', throttle: { bytesPerSec, quietHours: quietHours ?? '' } };
    this.control.write(`${JSON.stringify(control)}\n`);
  }

  endpoints(sessionToken: string, endpoints: ResticProxyEndpoint[]) {
    const control = { type: 'endpoints', endpoints: { sessionToken, endpoints } };
    this.control.write(`${JSON.stringify(control)}\n`);
  }

  async stop() {
    if (this.process.exitCode !== null || this.process.signalCode !== null) {
      return;
    }

    this.process.kill();
    await once(this.process, 'exit');
  }
}

async function readReady(child: ChildProcess, lines: Interface): Promise<ResticProxyReady> {
  const settled = new AbortController();
  const signal = AbortSignal.any([settled.signal, AbortSignal.timeout(RESTIC_PROXY_READY_TIMEOUT_MS)]);

  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal }),
      rejectOnClose(lines, signal),
      rejectOnSpawnError(child, signal),
    ]);

    return JSON.parse(line as string) as ResticProxyReady;
  } catch (error) {
    throw new Error(`${RESTIC_PROXY_BIN} did not report an address`, { cause: error });
  } finally {
    settled.abort();
  }
}

async function rejectOnClose(lines: Interface, signal: AbortSignal): Promise<never> {
  await once(lines, 'close', { signal });
  throw new Error(`${RESTIC_PROXY_BIN} exited before reporting an address`);
}

async function rejectOnSpawnError(child: ChildProcess, signal: AbortSignal): Promise<never> {
  const [error] = await once(child, 'error', { signal });
  throw error;
}
