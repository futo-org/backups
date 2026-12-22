import {
  futoBackupsGetConfig,
  futoBackupsUpdateConfig,
  type BandwidthDto,
  type ConfigUpdateRequestDto,
  type ConnectionsDto,
} from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import { refreshSpeedTest } from '$lib/services/speedTest.service';
import { handleError } from '$lib/utils/handle-error';
import { createMutation, createQuery } from '@tanstack/svelte-query';
import { gt } from 'svelte-i18n-lingui';

export const configKeys = {
  all: ['config'] as const,
};

const bytesPerSecPerMbps = 125_000;
export const defaultQuietHoursStart = '22:00';
export const defaultQuietHoursEnd = '06:00';

export type BandwidthForm = {
  mbps?: number;
  quiet: boolean;
  quietStart: string;
  quietEnd: string;
};

export const toBandwidthForm = ({
  bytesPerSec,
  quietHours,
}: BandwidthDto): BandwidthForm => {
  const [quietStart = defaultQuietHoursStart, quietEnd = defaultQuietHoursEnd] =
    quietHours?.split('-') ?? [];

  return {
    mbps: bytesPerSec ? bytesPerSec / bytesPerSecPerMbps : undefined,
    quiet: Boolean(quietHours),
    quietStart,
    quietEnd,
  };
};

export const toBytesPerSec = (mbps = 0) =>
  Math.max(0, Math.ceil(mbps)) * bytesPerSecPerMbps;

export const toBandwidthDto = ({
  mbps,
  quiet,
  quietStart,
  quietEnd,
}: BandwidthForm): BandwidthDto => {
  const bytesPerSec = toBytesPerSec(mbps);

  return {
    bytesPerSec,
    quietHours: bytesPerSec && quiet ? `${quietStart}-${quietEnd}` : undefined,
  };
};

export const toConnectionsOverride = (
  value: number | undefined,
  { min, max }: Pick<ConnectionsDto, 'min' | 'max'>,
): number | null =>
  value === undefined || Number.isNaN(value)
    ? null
    : Math.min(max, Math.max(min, Math.round(value)));

export const formatAutomaticConnections = ({
  placements,
}: Pick<ConnectionsDto, 'placements'>) => {
  const counts = placements.map(({ automatic }) => automatic);
  const lowest = Math.min(...counts);
  const highest = Math.max(...counts);

  return lowest === highest ? String(lowest) : `${lowest}–${highest}`;
};

export const useConfig = () =>
  createQuery(
    () => ({
      queryKey: configKeys.all,
      queryFn: () => futoBackupsGetConfig(),
    }),
    () => queryClient,
  );

export const useUpdateConfig = () =>
  createMutation(
    () => ({
      mutationFn: (dto: ConfigUpdateRequestDto) => futoBackupsUpdateConfig(dto),
      onSuccess: (config) => {
        queryClient.setQueryData(configKeys.all, config);
        refreshSpeedTest();
      },
      onError: (error) => handleError(error, gt`Failed to save settings`),
    }),
    () => queryClient,
  );
