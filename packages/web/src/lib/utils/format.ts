import { getBytesWithUnit } from '@futo-org/backups-orchestrator-ui';
import { getLocale } from '@immich/ui';

export const formatBytes = (bytes: number, maxPrecision?: number) => {
  const [size, unit] = getBytesWithUnit(bytes, maxPrecision);

  return `${size.toLocaleString(getLocale())} ${unit}`;
};
