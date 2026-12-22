export type FeatureFlagStage = 'experimental' | 'beta' | 'ga' | 'retired';

export const TESTING_GROUP_STAGES = ['experimental', 'beta', 'ga'] as const;

export type TestingGroupStage = (typeof TESTING_GROUP_STAGES)[number];

export interface TestingGroupScope {
  stage: string | null;
  flags: string[];
}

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
    default: true,
    stage: 'ga',
    description: 'Invite family members whose storage this account pays for',
    since: '1.28.0',
  },
  billing: {
    key: 'billing',
    default: true,
    stage: 'ga',
    description: 'Subscribe and pay for storage on the billing page',
    since: '1.35.0',
  },
  bitUnits: {
    key: 'bit-units',
    default: false,
    stage: 'experimental',
    description: 'Show storage sizes in bits instead of bytes',
    since: '1.36.0',
  },
  speedTest: {
    key: 'speed-test',
    default: false,
    stage: 'experimental',
    description: 'Test the connection speed to FUTO Backups from the apps',
    since: '1.48.0',
  },
} as const satisfies Record<string, FeatureFlagDefinition>;

export type FeatureFlagKey = (typeof FeatureFlags)[keyof typeof FeatureFlags]['key'];

export const featureFlagDefs = (): FeatureFlagDefinition[] => Object.values(FeatureFlags);

export const featureFlagByKey = (key: string): FeatureFlagDefinition | undefined =>
  featureFlagDefs().find((flag) => flag.key === key);

const stageRank = (stage: string) => TESTING_GROUP_STAGES.indexOf(stage as TestingGroupStage);

export const stagesGranting = (flagStage: string): TestingGroupStage[] =>
  TESTING_GROUP_STAGES.slice(0, stageRank(flagStage) + 1);

export const testingGroupGrants = (group: TestingGroupScope, flag: FeatureFlagDefinition): boolean =>
  group.flags.includes(flag.key) ||
  (group.stage !== null && stagesGranting(flag.stage).includes(group.stage as TestingGroupStage));

export const resolveFeatures = (
  overrides: ReadonlyArray<{ flag: string; value: boolean }>,
  testingGroups: ReadonlyArray<TestingGroupScope> = [],
): Record<string, boolean> => {
  const features: Record<string, boolean> = {};
  for (const flag of featureFlagDefs()) {
    features[flag.key] = flag.default || testingGroups.some((group) => testingGroupGrants(group, flag));
  }
  for (const override of overrides) {
    if (override.flag in features) {
      features[override.flag] = override.value;
    }
  }
  return features;
};
