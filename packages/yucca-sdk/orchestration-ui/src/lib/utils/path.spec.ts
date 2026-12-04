import { commonParent } from '$lib/utils/path';
import { describe, expect, it } from 'vitest';

describe('commonParent', () => {
  it.each<[string[], string | undefined]>([
    [[], undefined],
    [['/data/photos'], '/data/photos'],
    [['/data/photos', '/data/documents'], '/data'],
    [
      ['/data/photos/2024', '/data/photos/2025', '/data/photos'],
      '/data/photos',
    ],
    [['/data/photos', '/database'], '/'],
    [['/data', '/'], '/'],
    [
      [String.raw`C:\Users\me\Pictures`, String.raw`C:\Users\me\Documents`],
      String.raw`C:\Users\me`,
    ],
    [[String.raw`C:\Pictures`, String.raw`C:\Documents`], 'C:\\'],
    [[String.raw`C:\Pictures`, String.raw`D:\Pictures`], undefined],
  ])('%j → %j', (paths, expected) => {
    expect(commonParent(paths)).toBe(expected);
  });
});
