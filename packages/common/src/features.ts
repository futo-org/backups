export type FeatureFlagStage = 'experimental' | 'beta' | 'ga' | 'retired';

export interface FeatureFlagDefinition {
  key: string;
  default: boolean;
  stage: FeatureFlagStage;
  description: string;
  since: string;
}

export const FeatureFlags = {
  connectionRestic: {
    key: 'connection-restic',
    default: false,
    stage: 'experimental',
    description: 'Use raw restic (create restic connections / self-service tokens)',
    since: '0.22.0',
  },
  supportLogStreaming: {
    key: 'support-log-streaming',
    default: false,
    stage: 'experimental',
    description: 'Stream restic support-mode (-vv) logs from the client to FUTO',
    since: '1.9.0',
  },
  immichDatabaseDumpAlert: {
    key: 'immich-database-dump-alert',
    default: false,
    stage: 'experimental',
    description: 'Suggest turning off Immich nightly database backups when FUTO Backups is backing up Immich',
    since: '1.18.0',
  },
  families: {
    key: 'families',
    default: false,
    stage: 'experimental',
    description: 'Invite family members whose storage this account pays for',
    since: '1.28.0',
  },
  billing: {
    key: 'billing',
    default: false,
    stage: 'experimental',
    description: 'Subscribe and pay for storage on the billing page',
    since: '1.35.0',
  },
} as const satisfies Record<string, FeatureFlagDefinition>;

export type FeatureFlagKey = (typeof FeatureFlags)[keyof typeof FeatureFlags]['key'];

export const featureFlagDefs = (): FeatureFlagDefinition[] => Object.values(FeatureFlags);

export const featureFlagByKey = (key: string): FeatureFlagDefinition | undefined =>
  featureFlagDefs().find((flag) => flag.key === key);

export const resolveFeatures = (
  overrides: ReadonlyArray<{ flag: string; value: boolean }>,
): Record<string, boolean> => {
  const features: Record<string, boolean> = {};
  for (const flag of featureFlagDefs()) {
    features[flag.key] = flag.default;
  }
  for (const override of overrides) {
    if (override.flag in features) {
      features[override.flag] = override.value;
    }
  }
  return features;
};
