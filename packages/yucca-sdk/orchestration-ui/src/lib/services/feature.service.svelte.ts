import { getProvider } from '$lib/providers';

const BIT_UNITS_FEATURE = 'bit-units';

const features = $state({ bitUnits: false });

export const isBitUnitsEnabled = () => features.bitUnits;

export const loadFeatures = async () => {
  try {
    const flags = await getProvider().getFeatures();
    features.bitUnits = flags[BIT_UNITS_FEATURE] === true;
  } catch {
    features.bitUnits = false;
  }
};
