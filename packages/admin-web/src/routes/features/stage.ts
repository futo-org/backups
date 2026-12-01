import type { Color } from '@immich/ui';

const stageColors: Record<string, Color> = {
  experimental: 'warning',
  beta: 'info',
  ga: 'success',
  retired: 'secondary',
};

export const stageColor = (stage: string): Color => stageColors[stage] ?? 'secondary';
