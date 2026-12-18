import ImmichOnboardingSetupFlow from './ImmichOnboardingSetupFlow.svelte';
import '../../../../routes/layout.css';
import type { OnboardingStatusResponseDto } from '$lib/fetch-client';
import { createRawSnippet } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DateTime, Settings } from 'luxon';
import {
  handleSetupS3Storage,
  handleStartYuccaLogin,
} from '$lib/services/backend.service';
import { useConfigureAndStartImmichIntegration } from '$lib/services/integrations.service';
import {
  handleConfirmRecoveryKey,
  handleCurrentRecoveryKey,
  handleOnboardingStatus,
} from '$lib/services/onboarding.service';
import { handleCreateBackup } from '$lib/services/repository.service';
import { scheduleKeys } from '$lib/services/schedule.service';
import { queryClient } from '$lib/query-client';

const recoveryKey = 'abcd 1234 efgh 5678';
const configure = vi.fn();

vi.mock('$lib/fetch-client');
vi.mock('$lib/services/onboarding.service', { spy: true });
vi.mock('$lib/services/backend.service', { spy: true });
vi.mock('$lib/services/integrations.service', { spy: true });
vi.mock('$lib/services/repository.service', { spy: true });

const button = (name: string) =>
  page.getByRole('button', { name, exact: true });

const tick = (name: string) => page.getByRole('checkbox', { name }).click();

const startSetup = async (status: Partial<OnboardingStatusResponseDto>) => {
  vi.mocked(handleOnboardingStatus).mockResolvedValue({
    status: 'ready',
    requiresAuthentication: false,
    isAuthenticated: true,
    hasTelemetry: 'full',
    hasBackend: false,
    hasOnboardedKey: true,
    hasBackup: false,
    hasSchedule: false,
    hasSkippedExtraConfig: false,
    ...status,
  } as OnboardingStatusResponseDto);
  await render(ImmichOnboardingSetupFlow, {
    fallback: createRawSnippet((onStart: () => () => void) => ({
      render: () => '<button>Set up backups</button>',
      setup: (element) => element.addEventListener('click', () => onStart()()),
    })),
    children: createRawSnippet(() => ({
      render: () => '<p>Backups dashboard</p>',
    })),
  });
  await button('Set up backups').click();
};

const openBetaDisclaimer = async () => {
  await startSetup({});
  await button('Confirm FUTO Cloud').click();
  await button('Log in with FUTO Backups').click();
  await expect.element(page.getByText('FUTO Backups is in beta')).toBeVisible();
};

const createBackup = async () => {
  await tick('I understand FUTO Backups is in beta.');
  await button('Create backup').click();
  await expect.element(page.getByText('Start your first backup')).toBeVisible();
};

describe('Immich onboarding', () => {
  beforeEach(() => {
    vi.mocked(handleStartYuccaLogin).mockImplementation((onCreate) =>
      onCreate?.('backend'),
    );
    vi.mocked(handleCurrentRecoveryKey).mockResolvedValue({ recoveryKey });
    vi.mocked(handleConfirmRecoveryKey).mockResolvedValue();
    vi.mocked(handleCreateBackup).mockResolvedValue({ jobId: 'job' });
    configure.mockClear();
    const integration = {
      isPending: false,
      mutate: (
        backendId: string | undefined,
        { onSuccess }: { onSuccess: (data: { repositoryId: string }) => void },
      ) => {
        configure(backendId);
        onSuccess({ repositoryId: 'repository' });
      },
    } as unknown as ReturnType<typeof useConfigureAndStartImmichIntegration>;
    vi.mocked(useConfigureAndStartImmichIntegration).mockReturnValue(
      integration,
    );
    queryClient.setQueryData(scheduleKeys.all, {
      schedules: [],
      defaults: {
        daily: '0 3 * * *',
        weekly: '0 3 * * 0',
        monthly: '0 3 1 * *',
      },
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    vi.mocked(handleConfirmRecoveryKey).mockClear();
    vi.mocked(handleCreateBackup).mockClear();
    vi.mocked(handleStartYuccaLogin).mockClear();
  });

  it('runs a new installation through every step to its first backup', async () => {
    await startSetup({ hasTelemetry: 'none', hasOnboardedKey: false });
    await button('Continue').click();
    await button('Confirm FUTO Cloud').click();
    await button('Log in with FUTO Backups').click();
    await tick('I saved my recovery key somewhere safe.');
    await button('Continue').click();
    await page.getByRole('textbox', { name: 'Recovery key' }).fill(recoveryKey);
    await button('Confirm').click();
    await expect
      .element(page.getByText('FUTO Backups is in beta'))
      .toBeVisible();
    await createBackup();
    await button('Start backup').click();
    await expect.element(page.getByText('Backups dashboard')).toBeVisible();
    expect(handleConfirmRecoveryKey).toHaveBeenCalledOnce();
    expect(configure).toHaveBeenCalledOnce();
    expect(handleCreateBackup).toHaveBeenCalledExactlyOnceWith('repository');
  });

  it('backs up to S3 storage chosen instead of FUTO Cloud', async () => {
    vi.mocked(handleSetupS3Storage).mockImplementation((onCreate) => {
      onCreate?.('s3-backend');
      return Promise.resolve();
    });
    await startSetup({});
    await button('Confirm S3 Bucket').click();
    await expect
      .element(page.getByText('FUTO Backups is in beta'))
      .toBeVisible();
    await createBackup();

    await expect.element(page.getByText('S3 storage')).toBeVisible();
    expect(handleStartYuccaLogin).not.toHaveBeenCalled();
    expect(configure).toHaveBeenCalledExactlyOnceWith('s3-backend');
  });

  it('returns to the storage choice when the S3 form is cancelled', async () => {
    vi.mocked(handleSetupS3Storage).mockResolvedValue(undefined);
    await startSetup({});
    await button('Confirm S3 Bucket').click();

    await expect.element(button('Confirm FUTO Cloud')).toBeVisible();
    expect(configure).not.toHaveBeenCalled();
  });

  it('keeps the created backup without starting it when the first backup dialog is closed', async () => {
    await openBetaDisclaimer();
    await createBackup();
    await button('Close').click();
    await expect.element(page.getByText('Backups dashboard')).toBeVisible();
    expect(configure).toHaveBeenCalledOnce();
    expect(handleCreateBackup).not.toHaveBeenCalled();
  });

  it('creates nothing when the beta disclaimer is closed', async () => {
    await openBetaDisclaimer();
    await button('Close').click();
    await expect.element(button('Set up backups')).toBeVisible();
    expect(configure).not.toHaveBeenCalled();
  });

  describe('first backup dialog', () => {
    const zone = 'Europe/London';
    const localTimeZone = { tz: zone };
    const { defaultZone, defaultLocale } = Settings;

    const openFirstBackupAt = async (
      time: string,
      daily: string,
      timeZone: { tz?: string } = localTimeZone,
    ) => {
      vi.setSystemTime(DateTime.fromISO(time, { zone }).toJSDate());
      queryClient.setQueryData(scheduleKeys.all, {
        schedules: [],
        defaults: { daily, weekly: daily, monthly: daily },
        ...timeZone,
      });
      await openBetaDisclaimer();
      await createBackup();
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      Settings.defaultZone = zone;
      Settings.defaultLocale = 'en-GB';
    });

    afterEach(() => {
      vi.useRealTimers();
      Settings.defaultZone = defaultZone;
      Settings.defaultLocale = defaultLocale;
    });

    it('says the next backup runs today when its time is still ahead', async () => {
      await openFirstBackupAt('2026-11-17T01:00', '0 3 * * *');
      await expect
        .element(page.getByText('Next scheduled backup: today at 03:00'))
        .toBeVisible();
    });

    it('says the next backup runs tomorrow when the time has passed today', async () => {
      await openFirstBackupAt('2026-11-17T20:00', '0 3 * * *');
      await expect
        .element(page.getByText('Next scheduled backup: tomorrow at 03:00'))
        .toBeVisible();
    });

    it('shows the schedule without a next-run preview when the server time zone is unavailable', async () => {
      await openFirstBackupAt('2026-11-17T01:00', '0 3 * * *', {});
      await expect
        .element(
          page.getByText(
            'Between 03:00 and 04:00, every day (server time zone unavailable)',
          ),
        )
        .toBeVisible();
      await expect
        .element(page.getByText('Next scheduled backup:', { exact: false }))
        .not.toBeInTheDocument();
    });

    it('counts days in the server time zone and names it', async () => {
      await openFirstBackupAt('2026-11-18T01:00', '0 3 * * *', {
        tz: 'America/New_York',
      });
      await expect
        .element(
          page.getByText(
            'Between 03:00 and 04:00, every day (America/New York)',
          ),
        )
        .toBeVisible();
      await expect
        .element(
          page.getByText(
            'Next scheduled backup: tomorrow at 03:00 (America/New York)',
          ),
        )
        .toBeVisible();
    });
  });
});
