import { events, SocketEvent } from '$lib/events';
import {
  futoBackupsCancelSpeedTest,
  futoBackupsGetSpeedTest,
  futoBackupsGetSpeedTestResults,
  futoBackupsStartSpeedTest,
  type SpeedTestDto,
  type SpeedTestResultDto,
  type SpeedTestStatusResponseDto,
} from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import {
  refreshSpeedTest,
  useSpeedTestEventHandler,
} from '$lib/services/speedTest.service';
import { modalManager, setLocale } from '@immich/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
  speedTest,
  speedTestMeasurement,
  speedTestResult,
  speedTestStatus,
} from '../../../../test-mocks/speed-test';
import ShareSpeedTestModal from './ShareSpeedTestModal.svelte';
import SpeedTest from './SpeedTest.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const section = page.getByRole('region', { name: 'Connection speed' });
const testButton = page.getByRole('button', { name: 'Test connection speed' });
const shareButton = page.getByRole('button', { name: 'Share' });
const announcement = page.getByRole('status');

const open = async (
  status: Partial<SpeedTestStatusResponseDto> = {},
  results: SpeedTestResultDto[] = [],
) => {
  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(speedTestStatus(status));
  vi.mocked(futoBackupsGetSpeedTestResults).mockResolvedValue({ results });
  await render(SpeedTest);
};

const receive = (overrides: Partial<SpeedTestDto>) =>
  useSpeedTestEventHandler().onSpeedTestUpdate(
    new SocketEvent('SpeedTestUpdate', { test: speedTest(overrides) }),
  );

const live = (bitsPerSecond: number) => ({
  connections: 8,
  bitsPerSecond,
  elapsedMs: 7000,
  totalMs: 21_000,
});

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en-GB');
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
});

it('is left out where speed tests are not available', async () => {
  await open({ available: false });

  await vi.waitFor(() => expect(futoBackupsGetSpeedTest).toHaveBeenCalled());
  await expect.element(section).not.toBeInTheDocument();
  expect(futoBackupsGetSpeedTestResults).not.toHaveBeenCalled();
});

it('says when the status cannot be loaded, and tries again', async () => {
  queryClient.setDefaultOptions({ queries: { retry: false } });
  vi.mocked(futoBackupsGetSpeedTest).mockRejectedValueOnce(
    Object.assign(new Error('Bad Gateway'), {
      status: 502,
      data: { message: 'The server did not answer' },
    }),
  );
  vi.mocked(futoBackupsGetSpeedTestResults).mockResolvedValue({ results: [] });
  await render(SpeedTest);

  await expect
    .element(page.getByText('The server did not answer'))
    .toBeVisible();
  await expect.element(section).not.toBeInTheDocument();

  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(speedTestStatus());
  await page.getByRole('button', { name: 'Try again' }).click();

  await expect.element(testButton).toBeEnabled();
});

it('says what a test costs and who sees the result before it starts', async () => {
  await open();

  await expect.element(section).toMatchTextContent(/about 0\.6 GB of data/);
  await expect.element(section).toMatchTextContent(/limit doesn't apply/);
  await expect.element(section).toMatchTextContent(/FUTO support can see them/);
  await expect.element(testButton).toBeEnabled();
});

it.each([
  ['backup', /A backup is running or about to start/],
  ['restore', /A restore is running or about to start/],
] as const)(
  'cannot start while a %s runs, and says why',
  async (blockedBy, why) => {
    await open({ blockedBy });

    await expect.element(testButton).toBeDisabled();
    await expect.element(testButton).toHaveAccessibleDescription(why);
  },
);

it('follows a test from the queue to its result by keyboard', async () => {
  await open();
  vi.mocked(futoBackupsStartSpeedTest).mockResolvedValue(speedTest());
  await expect.element(testButton).toBeVisible();
  (testButton.element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect
    .element(
      page.getByText('Connecting to FUTO Backups…', { exact: true }).first(),
    )
    .toBeVisible();

  receive({
    state: 'waiting',
    direction: 'upload',
    position: 3,
    estimatedWaitSeconds: 140,
  });
  await expect
    .element(
      page.getByText(
        'You are number 3 in line. Your turn is about 2 minutes away.',
      ),
    )
    .toBeVisible();
  await expect
    .element(announcement)
    .toHaveTextContent(
      'Waiting to test your upload. You are number 3 in line.',
    );
  await expect
    .element(page.getByRole('button', { name: 'Cancel' }))
    .toHaveFocus();

  receive({ state: 'running', direction: 'upload', live: live(731_000_000) });
  await expect.element(page.getByText('731 Mbps')).toBeVisible();
  await expect.element(page.getByText('With 8 connections')).toBeVisible();
  await expect
    .element(page.getByRole('progressbar', { name: 'Testing your upload' }))
    .toHaveAttribute('aria-valuetext', '33%');
  await expect.element(announcement).toHaveTextContent('Testing your upload');

  const { upload, download } = speedTestResult();
  receive({ state: 'waiting', direction: 'download', position: 1, upload });
  await expect
    .element(page.getByText('16 connections, your current setting: 938 Mbps'))
    .toBeInTheDocument();
  await expect
    .element(page.getByText('Waiting to test your download', { exact: true }))
    .toBeVisible();

  receive({
    state: 'finished',
    direction: 'download',
    upload,
    download,
    result: speedTestResult(),
  });
  await expect.element(page.getByText(/\b22\b.*2026/)).toBeVisible();
  await expect
    .element(announcement)
    .toHaveTextContent(
      'The speed test finished. Upload 938 Mbps, download 941 Mbps.',
    );
  await expect.element(testButton).toHaveFocus();
  await expect.element(shareButton).toBeVisible();
});

it('cancels a waiting test', async () => {
  await open({ test: speedTest({ state: 'waiting', position: 2 }) });
  vi.mocked(futoBackupsCancelSpeedTest).mockResolvedValue(undefined as never);

  await page.getByRole('button', { name: 'Cancel' }).click();

  await vi.waitFor(() =>
    expect(futoBackupsCancelSpeedTest).toHaveBeenCalledOnce(),
  );
  receive({ state: 'cancelled' });
  await expect.element(testButton).toBeVisible();
  await expect
    .element(announcement)
    .toHaveTextContent('The speed test was cancelled.');
});

it('says that a backup stopped the test while that backup still runs', async () => {
  await open({
    blockedBy: 'backup',
    test: speedTest({ state: 'cancelled', reason: 'backup_started' }),
  });

  await expect
    .element(page.getByText('The test was stopped because a backup started.'))
    .toBeVisible();
  await expect.element(testButton).toBeDisabled();
});

it('explains a failed test and lets the user try again', async () => {
  await open({
    test: speedTest({ state: 'failed', reason: 'update_needed' }),
  });

  await expect
    .element(page.getByText(/restic-proxy on this server is too old/))
    .toBeVisible();
  await expect.element(testButton).toBeEnabled();
});

it('announces a test that failed before the request to start it returned', async () => {
  await open();
  const start = Promise.withResolvers<SpeedTestDto>();
  vi.mocked(futoBackupsStartSpeedTest).mockReturnValue(start.promise);
  await testButton.click();

  receive({ state: 'failed', reason: 'update_needed' });
  start.resolve(speedTest());

  await expect
    .element(announcement)
    .toMatchTextContent(/restic-proxy on this server is too old/);
});

it('keeps an update that arrives while an older status is still loading', async () => {
  await open();
  await expect.element(testButton).toBeEnabled();
  const olderStatus = Promise.withResolvers<SpeedTestStatusResponseDto>();
  vi.mocked(futoBackupsGetSpeedTest).mockReturnValue(olderStatus.promise);
  refreshSpeedTest();

  receive({ state: 'cancelled', reason: 'backup_started' });
  olderStatus.resolve(speedTestStatus({ blockedBy: 'backup' }));

  await expect.element(testButton).toBeDisabled();
  await expect
    .element(page.getByText('The test was stopped because a backup started.'))
    .toBeVisible();
});

it('looks for results it missed while it was disconnected', async () => {
  await open();
  await expect.element(testButton).toBeEnabled();
  vi.mocked(futoBackupsGetSpeedTestResults).mockResolvedValue({
    results: [speedTestResult()],
  });

  useSpeedTestEventHandler().onReconnect();

  await expect.element(shareButton).toBeVisible();
});

it('shows the result of an automatic test that finishes while it is open', async () => {
  await open();
  await expect.element(testButton).toBeEnabled();
  const result = speedTestResult({ trigger: 'automatic' });
  vi.mocked(futoBackupsGetSpeedTestResults).mockResolvedValue({
    results: [result],
  });

  receive({ state: 'finished', result });

  await expect.element(page.getByText(/short automatic check/)).toBeVisible();
  expect(announcement.element().textContent.trim()).toBe('');
});

it('does not reopen with the result of an account that was replaced', async () => {
  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(speedTestStatus());
  vi.mocked(futoBackupsGetSpeedTestResults).mockResolvedValue({
    results: [speedTestResult()],
  });
  const closed = await render(SpeedTest);
  await expect.element(shareButton).toBeVisible();
  await closed.unmount();
  await vi.waitFor(() =>
    expect(queryClient.getQueryCache().getAll()).toEqual([]),
  );

  await open({}, []);

  await expect.element(testButton).toBeEnabled();
  await expect.element(shareButton).not.toBeInTheDocument();
});

it('appears when an account is connected', async () => {
  await open({ available: false });
  await vi.waitFor(() => expect(futoBackupsGetSpeedTest).toHaveBeenCalled());
  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(speedTestStatus());

  events.dispatchEvent(
    new SocketEvent('BackendCreate', { backend: { type: 'yucca' } }),
  );

  await expect.element(testButton).toBeEnabled();
});

it('forgets the results of an account that was disconnected', async () => {
  await open({}, [speedTestResult()]);
  await expect.element(shareButton).toBeVisible();
  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(
    speedTestStatus({ available: false }),
  );
  events.dispatchEvent(
    new SocketEvent('BackendDelete', { backendId: 'account' }),
  );
  await expect.element(section).not.toBeInTheDocument();

  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(speedTestStatus());
  const results = Promise.withResolvers<{ results: SpeedTestResultDto[] }>();
  vi.mocked(futoBackupsGetSpeedTestResults).mockReturnValue(results.promise);
  events.dispatchEvent(
    new SocketEvent('BackendCreate', { backend: { type: 'yucca' } }),
  );

  await expect.element(testButton).toBeEnabled();
  await expect.element(shareButton).not.toBeInTheDocument();
  results.resolve({ results: [] });
});

it('looks again when a job starts or ends', async () => {
  await open();
  await expect.element(testButton).toBeEnabled();
  vi.mocked(futoBackupsGetSpeedTest).mockResolvedValue(
    speedTestStatus({ blockedBy: 'backup' }),
  );

  useSpeedTestEventHandler().onJobUpdate(
    new SocketEvent('JobUpdate', {
      jobId: 'job-1',
      repositoryId: 'repository-1',
      job: { status: 'running' as const },
    }),
  );

  await expect.element(testButton).toBeDisabled();
});

describe('the last result', () => {
  it('lists the speed for each connection count and marks the current setting', async () => {
    await open({}, [speedTestResult()]);

    const upload = page.getByRole('list', {
      name: 'Upload speed for each number of connections',
    });
    await expect
      .element(upload.getByRole('listitem').nth(0))
      .toMatchTextContent('4 connections: 412 Mbps');
    await expect
      .element(upload.getByRole('listitem').nth(1))
      .toMatchTextContent('16 connections, your current setting: 938 Mbps');
    await expect
      .element(page.getByText('Latency 23 ms, jitter 1.4 ms'))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          'Latency 85 ms while uploading, 85 ms while downloading',
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText(/Backups can be slower than this/))
      .toBeVisible();
  });

  it('says when the current setting was not measured', async () => {
    await open({ connections: 100 }, [speedTestResult()]);

    await expect
      .element(page.getByText(/Backups use 100 connections now/))
      .toBeVisible();
  });

  it('shows an automatic test, with its own limit and without sharing', async () => {
    await open({}, [
      speedTestResult({
        trigger: 'automatic',
        upload: speedTestMeasurement({ 16: 61_400_000 }),
        download: speedTestMeasurement(
          { 16: 985_000_000 },
          { maxBitsPerSecond: 1_000_000_000, cappedAt: 16 },
        ),
      }),
    ]);

    await expect.element(page.getByText('61 Mbps')).toBeVisible();
    await expect.element(page.getByText('1+ Gbps')).toBeVisible();
    await expect.element(page.getByText(/short automatic check/)).toBeVisible();
    await expect.element(shareButton).not.toBeInTheDocument();
  });

  it('cannot be shared without a download', async () => {
    await open({}, [speedTestResult({ download: null })]);

    await expect.element(page.getByText('Not measured')).toBeVisible();
    await expect.element(shareButton).not.toBeInTheDocument();
  });

  it('opens a preview to share', async () => {
    const opened = vi
      .spyOn(modalManager, 'open')
      .mockReturnValue(undefined as never);
    const result = speedTestResult();
    await open({}, [result]);

    await shareButton.click();

    expect(opened).toHaveBeenCalledWith(ShareSpeedTestModal, { result });
  });
});
