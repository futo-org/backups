import { jest } from '@jest/globals';
import type { WriteStream } from 'node:fs';
import { JobContext, type JobLogEvent } from './jobContext.js';

const megabyte = 1000 * 1000;

const createContext = () =>
  new JobContext(new AbortController().signal, { write: () => true } as unknown as WriteStream);

const status = (seconds: number, bytesDone: number, totalBytes: number, scanFinished = true) => {
  jest.setSystemTime(seconds * 1000);
  return {
    message_type: 'status',
    percent_done: bytesDone / totalBytes,
    bytes_done: bytesDone,
    total_bytes: totalBytes,
    ...(scanFinished ? { seconds_remaining: 1 } : {}),
  } as JobLogEvent;
};

const uploadSteadily = (context: JobContext, totalBytes: number, until: number, bytesPerSecond = 10 * megabyte) => {
  for (let second = 0; second <= until; second++) {
    context.log(status(second, second * bytesPerSecond, totalBytes));
  }
};

const unscannedStatus = (seconds: number, bytesDone: number) => {
  jest.setSystemTime(seconds * 1000);
  return { message_type: 'status', percent_done: 0, bytes_done: bytesDone } as JobLogEvent;
};

const unreadable = (item: string, during: string) =>
  ({
    message_type: 'error',
    error: { message: `open ${item}: permission denied` },
    during,
    item,
  }) as JobLogEvent;

const secondsRemaining = (context: JobContext) =>
  context.progress?.estimatedEndAt && (Date.parse(context.progress.estimatedEndAt) - Date.now()) / 1000;

describe(JobContext.name, () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives no estimate while restic is still scanning', () => {
    const context = createContext();

    for (let second = 0; second <= 60; second++) {
      context.log(status(second, second * 10 * megabyte, 2000 * megabyte, false));
    }

    expect(secondsRemaining(context)).toBeUndefined();
  });

  it('marks progress as scanning until restic has counted every file', () => {
    const context = createContext();

    context.log(status(0, 50 * megabyte, 400 * megabyte, false));
    expect(context.progress?.scanning).toBe(true);

    context.log(status(1, 60 * megabyte, 36_000 * megabyte));
    expect(context.progress?.scanning).toBe(false);
  });

  it('treats a restore as scanned from its first status', () => {
    const context = createContext();

    context.log({
      message_type: 'status',
      percent_done: 0.1,
      bytes_restored: 10 * megabyte,
      total_bytes: 100 * megabyte,
    } as JobLogEvent);

    expect(context.progress?.scanning).toBe(false);
  });

  it('ignores bytes read while scanning when estimating the upload rate', () => {
    const context = createContext();
    context.log(status(0, 844 * megabyte, 31_000 * megabyte, false));

    for (let second = 1; second <= 300; second++) {
      context.log(status(second, 844 * megabyte, 36_000 * megabyte));
    }

    expect(secondsRemaining(context)).toBeUndefined();
  });

  it('keeps the same progress when restic repeats an unchanged status', () => {
    const context = createContext();
    context.log(status(0, 844 * megabyte, 36_000 * megabyte, false));
    const progress = context.progress;

    context.log(status(1, 844 * megabyte, 36_000 * megabyte, false));

    expect(context.progress).toBe(progress);
  });

  it('estimates the time left from the average upload rate', () => {
    const context = createContext();

    uploadSteadily(context, 3000 * megabyte, 240);

    expect(secondsRemaining(context)).toBe(60);
  });

  it('reports the average upload speed once uploads have warmed up', () => {
    const context = createContext();

    uploadSteadily(context, 3000 * megabyte, 5);
    expect(context.progress?.bytesPerSecond).toBeUndefined();

    uploadSteadily(context, 3000 * megabyte, 240);
    expect(context.progress?.bytesPerSecond).toBe(10 * megabyte);
  });

  it('keeps reporting the upload speed once the backup outgrows the previous one', () => {
    const context = createContext();
    context.expectTotalBytes(100 * megabyte);

    for (let second = 0; second <= 60; second++) {
      context.log(unscannedStatus(second, second * 10 * megabyte));
    }

    expect(context.progress?.totalBytes).toBeUndefined();
    expect(context.progress?.bytesPerSecond).toBe(10 * megabyte);
  });

  it('reports the measured transfer speed while estimating from processed bytes', () => {
    const context = createContext();
    context.measureTransfer(() => (Date.now() / 1000) * 3 * megabyte);

    uploadSteadily(context, 3000 * megabyte, 240);

    expect(context.progress?.bytesPerSecond).toBe(3 * megabyte);
    expect(secondsRemaining(context)).toBe(60);
  });

  it('reports no speed while nothing is transferred', () => {
    const context = createContext();
    context.measureTransfer(() => 0);

    uploadSteadily(context, 3000 * megabyte, 240);

    expect(context.progress?.bytesPerSecond).toBeUndefined();
  });

  it('falls back to the processed bytes when the transfer cannot be measured', () => {
    const context = createContext();
    context.measureTransfer(jest.fn<() => number | undefined>());

    uploadSteadily(context, 3000 * megabyte, 240);

    expect(context.progress?.bytesPerSecond).toBe(10 * megabyte);
  });

  it('drops the upload speed when the backup summary arrives', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);

    context.log({
      message_type: 'summary',
      files_new: 1,
      files_changed: 0,
      total_files_processed: 1,
      total_bytes_processed: 3000 * megabyte,
      snapshot_id: 'abc',
    } as JobLogEvent);

    expect(context.progress?.bytesPerSecond).toBeUndefined();
  });

  it('reports nothing left once files grew past the scanned total', () => {
    const context = createContext();

    uploadSteadily(context, 1000 * megabyte, 240);

    expect(context.progress?.percentDone).toBe(1);
    expect(secondsRemaining(context)).toBe(0);
  });

  it('keeps the published end time while the estimate wobbles slightly', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);
    const publishedEnd = context.progress?.estimatedEndAt;

    context.log(status(241, 2405 * megabyte, 3000 * megabyte));
    context.log(status(242, 2420 * megabyte, 3000 * megabyte));

    expect(context.progress?.estimatedEndAt).toBe(publishedEnd);
  });

  it('eases towards a slower estimate while uploads stall instead of jumping to it', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);

    for (let second = 241; second <= 300; second++) {
      context.log(status(second, 2400 * megabyte, 3000 * megabyte));
    }

    expect(secondsRemaining(context)).toBeGreaterThan(0);
    expect(secondsRemaining(context)).toBeLessThan(60);
  });

  it('starts measuring the rate once uploads move after the scan', () => {
    const context = createContext();

    for (let second = 0; second <= 80; second++) {
      context.log(status(second, 836 * megabyte, 2000 * megabyte));
    }

    for (let second = 81; second <= 300; second++) {
      context.log(status(second, (836 + (second - 80) * 10) * megabyte, 4000 * megabyte));
    }

    expect(secondsRemaining(context)).toBeCloseTo(96, 0);
  });

  it('drops the estimate instead of failing when a stall pushes it past any representable time', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);

    for (let second = 241; second <= 241 + 6 * 60 * 60; second++) {
      context.log(status(second, 2400 * megabyte, 3000 * megabyte));
    }

    expect(context.progress?.estimatedEndAt).toBeUndefined();
  });

  it('starts a fresh estimate when the byte counter restarts', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);

    context.log(status(241, 0, 100 * megabyte));

    expect(secondsRemaining(context)).toBeUndefined();
  });

  it('finishes progress and clears files and the estimate when the backup summary arrives', () => {
    const context = createContext();
    uploadSteadily(context, 3000 * megabyte, 240);

    context.log({
      message_type: 'summary',
      files_new: 1,
      files_changed: 0,
      total_files_processed: 1,
      total_bytes_processed: 3000 * megabyte,
      snapshot_id: 'abc',
    } as JobLogEvent);

    expect(context.progress).toMatchObject({ percentDone: 1, currentFiles: [], totalBytes: 3000 * megabyte });
    expect(context.progress?.estimatedEndAt).toBeUndefined();
  });

  it("records how much data the backup uploaded in the job's summary", () => {
    const context = createContext();

    context.log({
      message_type: 'summary',
      files_new: 22,
      files_changed: 3,
      total_files_processed: 100,
      total_bytes_processed: 3000 * megabyte,
      data_added: 25 * megabyte,
      snapshot_id: 'abc',
    } as JobLogEvent);

    expect(context.outcome.summary).toMatchObject({
      type: 'backup',
      filesNew: 22,
      filesChanged: 3,
      dataAdded: 25 * megabyte,
    });
  });

  it('reports the files the backup resumed from an interrupted one while it runs', () => {
    const context = createContext();

    context.log({
      message_type: 'status',
      percent_done: 0.1,
      bytes_done: 40 * megabyte,
      total_bytes: 400 * megabyte,
      files_resumed: 3,
      bytes_resumed: 40 * megabyte,
    } as JobLogEvent);

    expect(context.progress).toMatchObject({ filesResumed: 3, bytesResumed: 40 * megabyte });
  });

  it("records the files the backup resumed from an interrupted one in the job's summary", () => {
    const context = createContext();

    context.log({
      message_type: 'summary',
      files_new: 22,
      files_changed: 3,
      total_files_processed: 100,
      total_bytes_processed: 3000 * megabyte,
      data_added: 25 * megabyte,
      files_resumed: 3,
      bytes_resumed: 40 * megabyte,
      snapshot_id: 'abc',
    } as JobLogEvent);

    expect(context.outcome.summary).toMatchObject({ type: 'backup', filesResumed: 3, bytesResumed: 40 * megabyte });
  });

  it('reports no resumed files for a backup that resumed nothing', () => {
    const context = createContext();

    context.log(status(0, 40 * megabyte, 400 * megabyte));
    expect(context.progress?.filesResumed).toBeUndefined();
    expect(context.progress?.bytesResumed).toBeUndefined();

    context.log({
      message_type: 'summary',
      files_new: 22,
      files_changed: 3,
      total_files_processed: 100,
      total_bytes_processed: 3000 * megabyte,
      snapshot_id: 'abc',
    } as JobLogEvent);
    expect(context.outcome.summary).toEqual({
      type: 'backup',
      filesNew: 22,
      filesChanged: 3,
      totalFilesProcessed: 100,
      totalBytesProcessed: 3000 * megabyte,
      snapshotId: 'abc',
    });
  });

  it('measures progress against the size of the previous backup when restic skips its scan', () => {
    const context = createContext();
    context.expectTotalBytes(1000 * megabyte);

    context.log(unscannedStatus(0, 250 * megabyte));

    expect(context.progress).toMatchObject({
      percentDone: 0.25,
      scanning: false,
      bytesDone: 250 * megabyte,
      totalBytes: 1000 * megabyte,
    });
  });

  it('estimates the end from the size of the previous backup', () => {
    const context = createContext();
    context.expectTotalBytes(1600 * megabyte);

    for (let second = 0; second <= 60; second++) {
      context.log(unscannedStatus(second, second * 10 * megabyte));
    }

    expect(secondsRemaining(context)).toBe(100);
  });

  it('holds at 99% without a total or an estimate once the backup outgrows the previous one', () => {
    const context = createContext();
    context.expectTotalBytes(1000 * megabyte);

    context.log(unscannedStatus(0, 900 * megabyte));
    context.log(unscannedStatus(1, 1200 * megabyte));

    expect(context.progress).toMatchObject({ percentDone: 0.99, scanning: false, bytesDone: 1200 * megabyte });
    expect(context.progress?.totalBytes).toBeUndefined();
    expect(context.progress?.estimatedEndAt).toBeUndefined();
  });

  it('stays below 100% while the backup approaches the size of the previous one', () => {
    const context = createContext();
    context.expectTotalBytes(1000 * megabyte);

    context.log(unscannedStatus(0, 999 * megabyte));

    expect(context.progress?.percentDone).toBe(0.99);
  });

  it.each([
    { name: 'smaller', finalBytes: 800 * megabyte },
    { name: 'larger', finalBytes: 1200 * megabyte },
  ])('reports the real size once a backup $name than the previous one finishes', ({ finalBytes }) => {
    const context = createContext();
    context.expectTotalBytes(1000 * megabyte);
    context.log(unscannedStatus(0, finalBytes));

    context.log({
      message_type: 'summary',
      files_new: 0,
      files_changed: 0,
      total_files_processed: 1,
      total_bytes_processed: finalBytes,
      snapshot_id: 'abc',
    } as JobLogEvent);

    expect(context.progress).toMatchObject({ percentDone: 1, bytesDone: finalBytes, totalBytes: finalBytes });
  });

  it('reports a finite percentage when the previous backup was empty', () => {
    const context = createContext();
    context.expectTotalBytes(0);

    context.log(unscannedStatus(0, 0));

    expect(context.progress).toMatchObject({ percentDone: 0.99, scanning: false });
    expect(context.progress?.totalBytes).toBeUndefined();
  });

  it("uses restic's own totals when it scans anyway", () => {
    const context = createContext();
    context.expectTotalBytes(1000 * megabyte);

    context.log(status(0, 100 * megabyte, 4000 * megabyte));

    expect(context.progress).toMatchObject({ percentDone: 0.025, totalBytes: 4000 * megabyte });
  });

  describe('unreadable files', () => {
    it('lists each path the backup could not read once, apart from the other errors', () => {
      const context = createContext();

      context.log(unreadable('/target/a', 'scan'));
      context.log(unreadable('/target/a', 'archival'));
      context.log(unreadable('/target/b', 'archival'));
      context.log({ message_type: 'error', error: { message: 'Database dump failed' } } as JobLogEvent);

      expect(context.outcome.unreadable).toEqual([
        { path: '/target/a', message: 'open /target/a: permission denied' },
        { path: '/target/b', message: 'open /target/b: permission denied' },
      ]);
      expect(context.outcome.errors).toEqual(['Database dump failed']);
    });

    it("drops restic's generic warning once the unreadable paths are listed", () => {
      const context = createContext();

      context.log(unreadable('/target/a', 'archival'));
      context.log({
        message_type: 'exit_error',
        code: 3,
        message: 'Warning: at least one source file could not be read',
      } as JobLogEvent);

      expect(context.outcome.errors).toEqual([]);
    });

    it('keeps errors about items outside of reading the source', () => {
      const context = createContext();

      context.log(unreadable('/restore/a', 'restore'));

      expect(context.outcome.unreadable).toBeUndefined();
      expect(context.outcome.errors).toEqual(['/restore/a: open /restore/a: permission denied']);
    });
  });
});
