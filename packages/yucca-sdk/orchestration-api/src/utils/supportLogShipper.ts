import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { clientHeaders } from './clientHeaders.js';

const gzipAsync = promisify(gzip);

export type SupportLogLine = {
  time: string;
  stream: 'stdout' | 'stderr' | 'meta';
  command: string;
  message: string;
};

export type SupportLogCredentials = { token: string; expiresAt: Date };

export type SupportLogEndpoint = {
  url: string;
  credentials: SupportLogCredentials;
  refresh: () => Promise<SupportLogCredentials>;
};

export type SupportLogShipperOptions = {
  maxBufferBytes: number;
  essentialReserveBytes: number;
  batchBytes: number;
  maxInFlight: number;
  flushIntervalMs: number;
  maxAttempts: number;
  finishTimeoutMs: number;
};

const DEFAULT_OPTIONS: SupportLogShipperOptions = {
  maxBufferBytes: 64 * 1024 * 1024,
  essentialReserveBytes: 8 * 1024 * 1024,
  batchBytes: 4 * 1024 * 1024,
  maxInFlight: 4,
  flushIntervalMs: 2000,
  maxAttempts: 8,
  finishTimeoutMs: 30_000,
};

const REFRESH_MARGIN_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;
const ABORT_GRACE_MS = 1000;

type Batch = { lines: string[]; bytes: number };

type Lane = 'essential' | 'expendable';

type InFlight = { lines: number; settled: boolean };

class PermanentError extends Error {}

export class SupportLogShipper {
  private readonly logger = LoggingRepository.create(SupportLogShipper.name);
  private readonly options: SupportLogShipperOptions;

  private current: Record<Lane, Batch> = { essential: { lines: [], bytes: 0 }, expendable: { lines: [], bytes: 0 } };
  private sealed: Record<Lane, Batch[]> = { essential: [], expendable: [] };
  private bufferedBytes = 0;
  private droppedSinceLastBatch = 0;
  private seq = 0;
  private readonly inFlight = new Map<InFlight, Promise<boolean>>();
  private refreshing?: Promise<SupportLogCredentials>;
  private timer?: NodeJS.Timeout;
  private finishing = false;
  private stopped = false;
  private readonly abort = new AbortController();

  droppedLines = 0;

  constructor(
    private readonly endpoint: SupportLogEndpoint,
    options: Partial<SupportLogShipperOptions> = {},
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.timer = setInterval(() => this.seal(), this.options.flushIntervalMs);
    this.timer.unref();
  }

  push(line: SupportLogLine, { expendable = false }: { expendable?: boolean } = {}) {
    const json = JSON.stringify(line);
    const bytes = Buffer.byteLength(json, 'utf8') + 1;
    const limit = this.options.maxBufferBytes + (expendable ? 0 : this.options.essentialReserveBytes);
    if (this.stopped || this.bufferedBytes + bytes > limit) {
      this.drop(1);
      return;
    }

    const current = this.current[expendable ? 'expendable' : 'essential'];
    current.lines.push(json);
    current.bytes += bytes;
    this.bufferedBytes += bytes;

    if (current.bytes >= this.options.batchBytes) {
      this.seal();
    }
  }

  async finish() {
    clearInterval(this.timer);
    this.finishing = true;
    this.seal();

    const drained = this.drain().then(() => true);
    const finished = await Promise.race([drained, sleep(this.options.finishTimeoutMs, false, { ref: false })]);

    this.stopped = true;
    if (!finished) {
      this.abort.abort();
      await Promise.race([drained, sleep(ABORT_GRACE_MS, false, { ref: false })]);
      for (const inFlight of this.inFlight.keys()) {
        this.settle(inFlight, false);
      }
    }

    this.drop(
      [...this.sealed.essential, ...this.sealed.expendable].reduce((total, batch) => total + batch.lines.length, 0),
    );
    this.sealed = { essential: [], expendable: [] };
  }

  private settle(inFlight: InFlight, delivered: boolean) {
    if (inFlight.settled) {
      return;
    }

    inFlight.settled = true;
    if (!delivered) {
      this.drop(inFlight.lines);
    }
  }

  private drop(lines: number) {
    this.droppedLines += lines;
    this.droppedSinceLastBatch += lines;
  }

  private seal() {
    for (const lane of ['essential', 'expendable'] as const) {
      if (this.current[lane].lines.length > 0) {
        this.sealed[lane].push(this.current[lane]);
        this.current[lane] = { lines: [], bytes: 0 };
      }
    }

    this.dispatchSealed();
  }

  private get sealedCount() {
    return this.sealed.essential.length + this.sealed.expendable.length;
  }

  private nextSealed() {
    return this.sealed.essential.shift() ?? this.sealed.expendable.shift();
  }

  private dispatchSealed() {
    const heldForFinal = this.finishing ? 1 : 0;
    while (!this.stopped && this.inFlight.size < this.options.maxInFlight && this.sealedCount > heldForFinal) {
      this.dispatch(this.nextSealed()!, false).catch((error: unknown) =>
        this.logger.warn('Failed to ship a support log batch', error),
      );
    }
  }

  private dispatch(batch: Batch, final: boolean): Promise<boolean> {
    this.bufferedBytes -= batch.bytes;
    const inFlight: InFlight = { lines: batch.lines.length, settled: false };
    const sent = this.send(batch, inFlight, final).finally(() => {
      this.inFlight.delete(inFlight);
      this.dispatchSealed();
    });
    this.inFlight.set(inFlight, sent);
    return sent;
  }

  private async drain() {
    while (this.inFlight.size > 0) {
      await Promise.race(this.inFlight.values());
    }

    if (this.stopped) {
      return;
    }

    const last = this.nextSealed();
    const finalSent = last !== undefined && (await this.dispatch(last, true));
    if (!finalSent && !this.stopped) {
      await this.dispatch({ lines: [], bytes: 0 }, true);
    }
    this.stopped = true;
  }

  private async send(batch: Batch, inFlight: InFlight, final: boolean): Promise<boolean> {
    const dropped = this.droppedSinceLastBatch;
    this.droppedSinceLastBatch = 0;
    const seq = this.seq++;
    const body = await gzipAsync(batch.lines.length > 0 ? batch.lines.join('\n') + '\n' : '');

    for (let attempt = 1; attempt <= this.options.maxAttempts; attempt++) {
      try {
        await this.post(body, seq, dropped, final);
        this.settle(inFlight, true);
        return true;
      } catch (error) {
        const aborted = this.abort.signal.aborted;
        if (aborted || error instanceof PermanentError || attempt === this.options.maxAttempts) {
          this.logger.warn(`Dropping support log batch ${seq} (${batch.lines.length} lines)`, error);
          this.settle(inFlight, false);
          this.droppedSinceLastBatch += dropped;
          return false;
        }

        try {
          await sleep(Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (attempt - 1)), undefined, { signal: this.abort.signal });
        } catch {
          this.settle(inFlight, false);
          this.droppedSinceLastBatch += dropped;
          return false;
        }
      }
    }

    return false;
  }

  private async post(body: Buffer, seq: number, dropped: number, final: boolean) {
    const { token } = await this.credentials();
    const response = await fetch(this.endpoint.url, {
      method: 'POST',
      headers: {
        ...clientHeaders(),
        authorization: `Bearer ${token}`,
        'content-type': 'application/x-ndjson',
        'content-encoding': 'gzip',
        'x-batch-seq': String(seq),
        'x-dropped-lines': String(dropped),
        ...(final && { 'x-batch-final': 'true' }),
      },
      body: new Uint8Array(body),
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });

    if (response.ok) {
      return;
    }

    if (response.status === 401) {
      if (this.endpoint.credentials.token === token) {
        this.endpoint.credentials = { ...this.endpoint.credentials, expiresAt: new Date(0) };
      }
      throw new Error('Support log token was rejected');
    }

    if (response.status >= 400 && response.status < 500) {
      throw new PermanentError(`Support log batch rejected with HTTP ${response.status}`);
    }

    throw new Error(`Support log batch failed with HTTP ${response.status}`);
  }

  private async credentials() {
    if (this.endpoint.credentials.expiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS) {
      return this.endpoint.credentials;
    }

    this.refreshing ??= this.endpoint.refresh().finally(() => {
      this.refreshing = undefined;
    });
    try {
      this.endpoint.credentials = await this.refreshing;
    } catch (error) {
      this.stopped = true;
      throw new PermanentError('Support log session can no longer be refreshed', { cause: error });
    }

    return this.endpoint.credentials;
  }
}
