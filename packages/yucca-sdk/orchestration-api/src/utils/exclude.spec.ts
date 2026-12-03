import { buildExcludeScopes, escapeGlob, isWithin, toExcludePattern } from './exclude.js';

const knownDirectories = [
  '**/restic-cache',
  '**/.cache/restic',
  '**/Library/Caches/restic',
  '**/Library/Caches/FUTO Backups',
  '**/futo-backups-cache',
  '**/.yucca',
  '**/futo-backups-data',
  '**/Library/Application Support/FUTO Backups',
];

describe(buildExcludeScopes.name, () => {
  it('excludes the configured paths and patterns under every backup path', () => {
    expect(
      buildExcludeScopes({
        paths: ['/target/home', '/target/media'],
        excludePaths: ['/target/home/Downloads'],
        excludePatterns: ['*.tmp', '/target/media/**/thumbs'],
        skipKnownDirectories: false,
      }),
    ).toEqual([
      {
        paths: ['/target/home', '/target/media'],
        patterns: ['/target/home/Downloads', '**/*.tmp', '/target/media/**/thumbs'],
      },
    ]);
  });

  it('skips the caches and state of restic and FUTO Backups, including its own cache', () => {
    const [scope] = buildExcludeScopes({
      paths: ['/target'],
      excludePaths: [],
      excludePatterns: [],
      cachePath: '/cache',
      skipKnownDirectories: true,
    });

    expect(scope.patterns).toEqual(expect.arrayContaining([...knownDirectories, '/cache']));
  });

  it('sends no scope for the backup paths when there is nothing to exclude', () => {
    expect(
      buildExcludeScopes({
        paths: ['/target'],
        excludePaths: [],
        excludePatterns: [],
        cachePath: '/cache',
        skipKnownDirectories: false,
      }),
    ).toEqual([]);
  });

  it('adds the configured exclusions to each Immich library and leaves library paths to their own scope', () => {
    const scopes = buildExcludeScopes({
      paths: ['/upload', '/photos'],
      excludePaths: [],
      excludePatterns: ['**/*.xmp'],
      libraries: [
        { paths: ['/photos'], patterns: ['**/@eaDir/**'] },
        { paths: ['/photos/raw'], patterns: [] },
      ],
      skipKnownDirectories: false,
    });

    expect(scopes).toEqual([
      { paths: ['/upload'], patterns: ['**/*.xmp'] },
      { paths: ['/photos'], patterns: ['**/@eaDir/**', '**/*.xmp'] },
      { paths: ['/photos/raw'], patterns: ['**/*.xmp'] },
    ]);
  });

  it("keeps this instance's own state when the backup includes it, minus the caches inside it", () => {
    const [scope, ...rest] = buildExcludeScopes({
      paths: ['/home/me'],
      excludePaths: [],
      excludePatterns: [],
      cachePath: '/home/me/.cache/futo',
      includedStatePath: '/home/me/.yucca',
      skipKnownDirectories: true,
    });

    expect(rest).toEqual([]);
    expect(scope.patterns).toEqual(expect.arrayContaining(['**/restic-cache', '/home/me/.cache/futo']));
    expect(scope.patterns).not.toContain('**/.yucca');
  });

  it('keeps state inside a known directory name by leaving that name out', () => {
    const [scope] = buildExcludeScopes({
      paths: ['/srv'],
      excludePaths: [],
      excludePatterns: [],
      includedStatePath: '/srv/futo-backups-data/_data',
      skipKnownDirectories: true,
    });

    expect(scope.patterns).not.toContain('**/futo-backups-data');
    expect(scope.patterns).toContain('**/.yucca');
  });

  it('still excludes included state whose parent the backup excludes', () => {
    expect(
      buildExcludeScopes({
        paths: ['/target'],
        excludePaths: ['/target/private'],
        excludePatterns: [],
        includedStatePath: '/target/private/.yucca',
        skipKnownDirectories: true,
      }),
    ).toEqual([{ paths: ['/target'], patterns: expect.arrayContaining(['/target/private']) }]);
  });

  it('treats a folder whose name starts with two dots as inside its library', () => {
    expect(
      buildExcludeScopes({
        paths: ['/photos/..raw'],
        excludePaths: [],
        excludePatterns: ['*.tmp'],
        libraries: [{ paths: ['/photos'], patterns: ['**/@eaDir/**'] }],
        skipKnownDirectories: false,
      }),
    ).toEqual([
      { paths: [], patterns: ['**/*.tmp'] },
      { paths: ['/photos'], patterns: ['**/@eaDir/**', '**/*.tmp'] },
    ]);
  });

  it('leaves a backup path inside another one to the enclosing scope', () => {
    expect(
      buildExcludeScopes({
        paths: ['/target', '/target/private/nested', '/target/'],
        excludePaths: ['/target/private'],
        excludePatterns: [],
        skipKnownDirectories: false,
      }),
    ).toEqual([{ paths: ['/target'], patterns: ['/target/private'] }]);
  });

  it('excludes a library root inside an excluded path by its own path', () => {
    const [, library] = buildExcludeScopes({
      paths: ['/target', '/target/private/photos'],
      excludePaths: ['/target/private'],
      excludePatterns: [],
      libraries: [{ paths: ['/target/private/photos'], patterns: [] }],
      skipKnownDirectories: false,
    });

    expect(library).toEqual({
      paths: ['/target/private/photos'],
      patterns: ['/target/private', '/target/private/photos'],
    });
  });

  it('matches excluded paths literally', () => {
    const [scope] = buildExcludeScopes({
      paths: ['/target'],
      excludePaths: ['/target/Photos {2024}/[raw]*?'],
      excludePatterns: [],
      skipKnownDirectories: false,
    });

    expect(scope.patterns).toEqual([String.raw`/target/Photos \{2024\}/\[raw\]\*\?`]);
  });
});

describe(toExcludePattern.name, () => {
  it.each([
    ['node_modules', '**/node_modules'],
    ['*.tmp', '**/*.tmp'],
    ['cache/', '**/cache'],
    ['  .git  ', '**/.git'],
    ['**/@eaDir/**', '**/@eaDir/**'],
    ['/target/scratch', '/target/scratch'],
    ['/', '/'],
    ['   ', ''],
  ])('turns %j into %j', (pattern, expected) => {
    expect(toExcludePattern(pattern)).toBe(expected);
  });
});

describe(escapeGlob.name, () => {
  it('escapes every globset metacharacter', () => {
    expect(escapeGlob(String.raw`a\b*c?d[e]f{g,h}`)).toBe(String.raw`a\\b\*c\?d\[e\]f\{g\,h\}`);
  });
});

describe(isWithin.name, () => {
  it.each([
    ['/photos', '/photos', true],
    ['/photos/a', '/photos', true],
    ['/photos/..raw', '/photos', true],
    ['/photos/..', '/photos', false],
    ['/photo', '/photos', false],
    ['/', '/photos', false],
  ])('%s within %s is %s', (path, root, within) => {
    expect(isWithin(path, root)).toBe(within);
  });
});
