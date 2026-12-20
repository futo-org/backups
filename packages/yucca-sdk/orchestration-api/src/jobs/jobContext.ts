import type { BackupMessage, ErrorMessage, ForgetMessage, RestoreMessage } from '@futo-org/restic-wrapper';
import { type Writable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';
import { type JobOutcomeDto, type JobProgressDto } from '../dto/job.dto.js';
import { easeRemaining, holdPublishedEnd, type ShownEstimate } from '../utils/endEstimate.js';
import { getBytesPerMs, sampleUploadRate, startUploadRate, type UploadRate } from '../utils/uploadRate.js';

export type JobLogEvent = BackupMessage | RestoreMessage | ErrorMessage | ForgetMessage;

const MAX_ESTIMATED_PERCENT_DONE = 0.99;

const SOURCE_READ_PHASES = new Set(['scan', 'archival']);
const UNREADABLE_SOURCE_EXIT_CODE = 3;

type StatusMessage<T> = Extract<T, { message_type: 'status' }>;
type ResticStatus = StatusMessage<BackupMessage> & Partial<StatusMessage<RestoreMessage>>;

export class JobContext {
  readonly outcome: JobOutcomeDto = { errors: [] };
  progress?: JobProgressDto;

  private scanFinished = false;
  private expectedBytes?: number;
  private rate?: UploadRate;
  private transferred?: () => number | undefined;
  private transferRate?: UploadRate;
  private shown?: ShownEstimate;
  private readonly unreadablePaths = new Set<string>();

  constructor(
    readonly signal: AbortSignal,
    readonly logWriter: Writable,
  ) {}

  expectTotalBytes(bytes: number) {
    this.expectedBytes = bytes;
  }

  measureTransfer(transferred: () => number | undefined) {
    this.transferred = transferred;
  }

  note(message: string) {
    this.logWriter.write(JSON.stringify({ message_type: 'note', message }) + '\n');
  }

  log(event: JobLogEvent) {
    this.logWriter.write(JSON.stringify(event) + '\n');

    if (Array.isArray(event)) {
      this.outcome.summary = {
        type: 'prune',
        kept: event.reduce((total, { keep }) => total + (keep?.length ?? 0), 0),
        removed: event.reduce((total, { remove }) => total + (remove?.length ?? 0), 0),
      };
      return;
    }

    switch (event.message_type) {
      case 'status': {
        const status: ResticStatus = event;
        const bytesDone = status.bytes_done ?? status.bytes_restored;
        const expected = status.total_bytes === undefined ? this.expectedBytes : undefined;
        const outgrown = expected !== undefined && (bytesDone ?? 0) >= expected;
        const totalBytes = outgrown ? undefined : (expected ?? status.total_bytes);

        this.scanFinished ||=
          expected !== undefined || status.seconds_remaining !== undefined || status.bytes_restored !== undefined;

        let percentDone = Math.min(status.percent_done, 1);
        if (expected !== undefined) {
          percentDone = outgrown
            ? MAX_ESTIMATED_PERCENT_DONE
            : Math.min((bytesDone ?? 0) / expected, MAX_ESTIMATED_PERCENT_DONE);
        }

        const progress = {
          percentDone,
          scanning: !this.scanFinished,
          estimatedEndAt: this.estimateEnd(bytesDone, totalBytes),
          bytesPerSecond: this.sampleBytesPerSecond(),
          bytesDone,
          totalBytes,
          filesResumed: status.files_resumed,
          bytesResumed: status.bytes_resumed,
          currentFiles: status.current_files ?? [],
        };

        if (!isDeepStrictEqual(progress, this.progress)) {
          this.progress = progress;
        }

        break;
      }
      case 'summary': {
        this.progress = {
          ...this.progress,
          ...('total_bytes_processed' in event && {
            bytesDone: event.total_bytes_processed,
            totalBytes: event.total_bytes_processed,
          }),
          percentDone: 1,
          scanning: false,
          estimatedEndAt: undefined,
          bytesPerSecond: undefined,
          currentFiles: [],
        };

        this.outcome.summary ??=
          'files_new' in event
            ? {
                type: 'backup',
                filesNew: event.files_new,
                filesChanged: event.files_changed,
                totalFilesProcessed: event.total_files_processed,
                totalBytesProcessed: event.total_bytes_processed,
                dataAdded: event.data_added,
                filesResumed: event.files_resumed,
                bytesResumed: event.bytes_resumed,
                snapshotId: event.snapshot_id,
              }
            : {
                type: 'restore',
                filesRestored: event.files_restored ?? 0,
                filesSkipped: event.files_skipped ?? 0,
                bytesRestored: event.bytes_restored ?? 0,
              };
        break;
      }
      case 'error': {
        const message = event.error?.message ?? event.message ?? 'Unknown error';
        if (event.item && SOURCE_READ_PHASES.has(event.during ?? '')) {
          this.recordUnreadable(event.item, message);
        } else {
          this.outcome.errors.push(event.item ? `${event.item}: ${message}` : message);
        }
        break;
      }
      case 'exit_error': {
        if (event.code === UNREADABLE_SOURCE_EXIT_CODE && this.unreadablePaths.size > 0) {
          break;
        }

        this.outcome.errors.push(`restic exited with code ${event.code}: ${event.message}`);
        break;
      }
      case 'raw': {
        this.outcome.errors.push(event.message);
        break;
      }
    }
  }

  private recordUnreadable(path: string, message: string) {
    if (this.unreadablePaths.has(path)) {
      return;
    }

    this.unreadablePaths.add(path);
    this.outcome.unreadable ??= [];
    this.outcome.unreadable.push({ path, message });
  }

  private estimateEnd(bytesDone: number | undefined, totalBytes: number | undefined) {
    const now = Date.now();
    if (bytesDone === undefined || !this.scanFinished) {
      this.rate = undefined;
      this.shown = undefined;
      return;
    }

    if (!this.rate || bytesDone < this.rate.lastBytes) {
      this.rate = startUploadRate(bytesDone, now);
      this.shown = undefined;
      return;
    }

    this.rate = sampleUploadRate(this.rate, bytesDone, now);
    if (totalBytes === undefined) {
      this.shown = undefined;
      return;
    }

    const bytesPerMs = getBytesPerMs(this.rate);
    if (bytesPerMs === undefined) {
      return this.progress?.estimatedEndAt;
    }

    this.shown = easeRemaining(this.shown, Math.max(totalBytes - bytesDone, 0) / bytesPerMs, now);
    return holdPublishedEnd(this.progress?.estimatedEndAt, this.shown);
  }

  private sampleBytesPerSecond() {
    const transferred = this.transferred?.();
    if (transferred !== undefined) {
      const now = Date.now();
      this.transferRate =
        !this.transferRate || transferred < this.transferRate.lastBytes
          ? startUploadRate(transferred, now)
          : sampleUploadRate(this.transferRate, transferred, now);
    }

    const rate = this.transferRate ?? this.rate;
    const bytesPerMs = rate && getBytesPerMs(rate);
    return bytesPerMs === undefined ? undefined : Math.round(bytesPerMs * 1000);
  }
}
