import { nextRunsDraft, supportRunOptions } from '$lib/utils/supportMode';
import { describe, expect, it } from 'vitest';

describe('nextRunsDraft', () => {
  it('follows runs being used up while the count is untouched', () => {
    expect(nextRunsDraft(1, 1, 0)).toBeUndefined();
    expect(nextRunsDraft(3, 3, 2)).toBe(2);
  });

  it('keeps a count the user is still editing', () => {
    expect(nextRunsDraft(5, 1, 0)).toBe(5);
  });
});

describe('supportRunOptions', () => {
  it('offers Off and the preset counts', () => {
    expect(supportRunOptions(undefined, 20)).toEqual([0, 1, 3, 5, 10, 20]);
  });

  it('keeps a remaining count that is not a preset', () => {
    expect(supportRunOptions(2, 20)).toEqual([0, 1, 2, 3, 5, 10, 20]);
  });

  it('never offers more than the maximum', () => {
    expect(supportRunOptions(undefined, 5)).toEqual([0, 1, 3, 5]);
  });
});
