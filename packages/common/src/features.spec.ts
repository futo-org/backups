import { describe, expect, it } from 'vitest';
import { FeatureFlagDefinition, resolveFeatures, stagesGranting, testingGroupGrants } from './features.js';

const flag = (stage: FeatureFlagDefinition['stage']): FeatureFlagDefinition => ({
  key: `${stage}-flag`,
  default: false,
  stage,
  description: '',
  since: '0.0.0',
});

describe('stagesGranting', () => {
  it('lets groups of the same or an earlier stage see a flag', () => {
    expect(stagesGranting('experimental')).toEqual(['experimental']);
    expect(stagesGranting('beta')).toEqual(['experimental', 'beta']);
    expect(stagesGranting('ga')).toEqual(['experimental', 'beta', 'ga']);
  });

  it('never grants retired flags by stage', () => {
    expect(stagesGranting('retired')).toEqual([]);
  });
});

describe('testingGroupGrants', () => {
  it('grants flags at the group stage and riper', () => {
    const experimental = { stage: 'experimental', flags: [] };
    const beta = { stage: 'beta', flags: [] };

    expect(testingGroupGrants(experimental, flag('experimental'))).toBe(true);
    expect(testingGroupGrants(experimental, flag('beta'))).toBe(true);
    expect(testingGroupGrants(beta, flag('beta'))).toBe(true);
    expect(testingGroupGrants(beta, flag('experimental'))).toBe(false);
    expect(testingGroupGrants(experimental, flag('retired'))).toBe(false);
  });

  it('grants flags it lists by key', () => {
    expect(testingGroupGrants({ stage: null, flags: ['beta-flag'] }, flag('beta'))).toBe(true);
    expect(testingGroupGrants({ stage: null, flags: ['beta-flag'] }, flag('experimental'))).toBe(false);
  });
});

describe('resolveFeatures', () => {
  it('turns on flags a testing group grants', () => {
    expect(resolveFeatures([], [{ stage: null, flags: ['bit-units'] }])).toEqual(
      expect.objectContaining({ 'bit-units': true, 'support-log-streaming': false }),
    );
  });

  it('lets a per-user override beat a testing group', () => {
    expect(resolveFeatures([{ flag: 'bit-units', value: false }], [{ stage: 'experimental', flags: [] }])).toEqual(
      expect.objectContaining({ 'bit-units': false, 'support-log-streaming': true }),
    );
  });
});
