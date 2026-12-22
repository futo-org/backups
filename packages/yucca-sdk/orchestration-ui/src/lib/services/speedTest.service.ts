import ShareSpeedTestModal from '$lib/components/settings/speedTest/ShareSpeedTestModal.svelte';
import type { SocketEvent } from '$lib/events';
import {
  futoBackupsCancelSpeedTest,
  futoBackupsGetSpeedTest,
  futoBackupsGetSpeedTestImage,
  futoBackupsGetSpeedTestResults,
  futoBackupsStartSpeedTest,
  type BackendDto,
  type SpeedTestDto,
  type SpeedTestImageTheme,
  type SpeedTestResultDto,
  type SpeedTestStatusResponseDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import type { JobUpdateEvent } from '$lib/services/job.service';
import { handleError } from '$lib/utils/handle-error';
import { isSpeedTestUnfinished } from '$lib/utils/speedTest';
import { modalManager } from '@immich/ui';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt } from 'svelte-i18n-lingui';

const UNFINISHED_REFETCH_INTERVAL_MS = 10_000;
// Nothing here notices an account change while the section is closed, so it must not reopen with another account's result.
const FORGET_WHEN_CLOSED = 0;

export type SpeedTestUpdateEvent = SocketEvent<{ test: SpeedTestDto }>;

export const speedTestKeys = {
  all: ['speed-test'] as const,
  status: ['speed-test', 'status'] as const,
  results: ['speed-test', 'results'] as const,
  image: (id: string, theme: SpeedTestImageTheme) =>
    ['speed-test', 'image', id, theme] as const,
};

let lastPushedTest: SpeedTestDto | undefined;

const getStatusWithNewestTest =
  async (): Promise<SpeedTestStatusResponseDto> => {
    const pushedBeforeRequest = lastPushedTest;
    const status = await futoBackupsGetSpeedTest();
    return lastPushedTest && lastPushedTest !== pushedBeforeRequest
      ? { ...status, test: lastPushedTest }
      : status;
  };

export const useSpeedTest = () =>
  createQuery(
    () => ({
      queryKey: speedTestKeys.status,
      queryFn: getStatusWithNewestTest,
      gcTime: FORGET_WHEN_CLOSED,
      refetchInterval: ({ state }) =>
        isSpeedTestUnfinished(state.data?.test)
          ? UNFINISHED_REFETCH_INTERVAL_MS
          : false,
    }),
    () => queryClient,
  );

export const useSpeedTestResults = (isEnabled: () => boolean) =>
  createQuery(
    () => ({
      queryKey: speedTestKeys.results,
      queryFn: () =>
        futoBackupsGetSpeedTestResults().then(({ results }) => results),
      gcTime: FORGET_WHEN_CLOSED,
      enabled: isEnabled(),
    }),
    () => queryClient,
  );

const getSpeedTestImage = async (id: string, theme: SpeedTestImageTheme) => {
  try {
    return await futoBackupsGetSpeedTestImage(id, { theme });
  } catch (error) {
    const { data } = error as { data?: unknown };
    throw data instanceof Blob
      ? Object.assign(error as Error, { data: await data.text() })
      : error;
  }
};

export const useSpeedTestImage = (
  id: () => string,
  theme: () => SpeedTestImageTheme,
) =>
  createQuery(
    () => ({
      queryKey: speedTestKeys.image(id(), theme()),
      queryFn: () => getSpeedTestImage(id(), theme()),
      staleTime: Infinity,
    }),
    () => queryClient,
  );

export const refreshSpeedTest = () =>
  void queryClient.invalidateQueries({ queryKey: speedTestKeys.status });

const refreshSpeedTestResults = () =>
  void queryClient.invalidateQueries({ queryKey: speedTestKeys.results });

const forgetSpeedTests = () => {
  lastPushedTest = undefined;
  void queryClient.resetQueries({ queryKey: speedTestKeys.all });
};

const setSpeedTest = (test: SpeedTestDto) => {
  lastPushedTest = test;
  queryClient.setQueryData<SpeedTestStatusResponseDto>(
    speedTestKeys.status,
    (status) => status && { ...status, test },
  );

  if (!isSpeedTestUnfinished(test)) {
    refreshSpeedTestResults();
  }
};

export const useStartSpeedTest = () =>
  createMutation(
    () => ({
      mutationFn: () => futoBackupsStartSpeedTest(),
      onSuccess: (test) => {
        const status = queryClient.getQueryData<SpeedTestStatusResponseDto>(
          speedTestKeys.status,
        );
        if (status?.test?.id !== test.id) {
          setSpeedTest(test);
        }
      },
      onError: (error) => {
        handleError(error, gt`Failed to start the speed test`, {
          showServerMessage: false,
        });
        refreshSpeedTest();
      },
    }),
    () => queryClient,
  );

export const useCancelSpeedTest = () =>
  createMutation(
    () => ({
      mutationFn: () => futoBackupsCancelSpeedTest(),
      onError: (error) =>
        handleError(error, gt`Failed to cancel the speed test`),
    }),
    () => queryClient,
  );

export const useSpeedTestEventHandler = () => ({
  onSpeedTestUpdate: ({ data }: SpeedTestUpdateEvent) =>
    setSpeedTest(data.test),
  onJobCreate: refreshSpeedTest,
  onJobUpdate({ data }: JobUpdateEvent) {
    if (data.job.status) {
      refreshSpeedTest();
    }
  },
  onBackendCreate({ data }: SocketEvent<{ backend: BackendDto }>) {
    if (data.backend.type === 'yucca') {
      forgetSpeedTests();
    }
  },
  onBackendDelete: forgetSpeedTests,
  onReconnect() {
    refreshSpeedTest();
    refreshSpeedTestResults();
  },
});

export const handleShareSpeedTest = (result: SpeedTestResultDto) =>
  void modalManager.open(ShareSpeedTestModal, { result });
