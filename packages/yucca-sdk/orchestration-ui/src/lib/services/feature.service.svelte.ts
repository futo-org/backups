import { getProvider } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { createQuery } from '@tanstack/svelte-query';

const BIT_UNITS_FEATURE = 'bit-units';

export const featureKeys = {
  all: ['features'] as const,
};

const features = $state({ bitUnits: false });

export const isBitUnitsEnabled = () => features.bitUnits;

export const resetFeatures = () => {
  features.bitUnits = false;
};

const loadFeatures = async () => {
  const flags = await getProvider().getFeatures();
  features.bitUnits = flags[BIT_UNITS_FEATURE] === true;
  return flags;
};

export const useFeatures = () =>
  createQuery(
    () => ({
      queryKey: featureKeys.all,
      queryFn: loadFeatures,
      retry: false,
    }),
    () => queryClient,
  );

export const invalidateFeatures = () =>
  queryClient.invalidateQueries({ queryKey: featureKeys.all });
