import { isAbsolute, relative, resolve } from 'node:path';

export type ExcludeScope = { paths: string[]; patterns: string[] };

const KNOWN_CACHE_DIRECTORIES = [
  'restic-cache',
  '.cache/restic',
  'Library/Caches/restic',
  'Library/Caches/FUTO Backups',
  'futo-backups-cache',
];

const KNOWN_STATE_DIRECTORIES = ['.yucca', 'futo-backups-data', 'Library/Application Support/FUTO Backups'];

type ExcludeOptions = {
  paths: string[];
  excludePaths: string[];
  excludePatterns: string[];
  libraries?: ExcludeScope[];
  cachePath?: string;
  includedStatePath?: string;
  skipKnownDirectories: boolean;
};

export const escapeGlob = (path: string) => path.replaceAll(/[\\*?[\]{},]/g, String.raw`\$&`);

const atAnyDepth = (path: string) => `**/${escapeGlob(path)}`;

export const toExcludePattern = (pattern: string) => {
  const trimmed = pattern.trim().replace(/(.)\/+$/, '$1');
  if (!trimmed || isAbsolute(trimmed) || trimmed.startsWith('**')) {
    return trimmed;
  }

  return `**/${trimmed}`;
};

const isWithin = (path: string, root: string) => !relative(resolve(root), resolve(path)).startsWith('..');

// FUTO restic keeps an item when any scope containing it keeps it, so every pattern that must apply everywhere is
// repeated in each scope, and backup paths inside an Immich library are left to that library's scope.
export function buildExcludeScopes({
  paths,
  excludePaths,
  excludePatterns,
  libraries = [],
  cachePath,
  includedStatePath,
  skipKnownDirectories,
}: ExcludeOptions): ExcludeScope[] {
  const configured = [
    ...excludePaths.map((path) => escapeGlob(resolve(path))),
    ...excludePatterns.map((pattern) => toExcludePattern(pattern)).filter(Boolean),
  ];
  const caches = skipKnownDirectories
    ? [
        ...KNOWN_CACHE_DIRECTORIES.map((path) => atAnyDepth(path)),
        ...(cachePath ? [escapeGlob(resolve(cachePath))] : []),
      ]
    : [];
  const states = skipKnownDirectories ? KNOWN_STATE_DIRECTORIES.map((path) => atAnyDepth(path)) : [];
  const everywhere = [...configured, ...caches, ...states];

  const libraryRoots = libraries.flatMap((library) => library.paths);
  const outsideLibraries = paths.filter((path) => !libraryRoots.some((root) => isWithin(path, root)));

  return [
    { paths: outsideLibraries, patterns: everywhere },
    ...libraries.map((library) => ({ paths: library.paths, patterns: [...library.patterns, ...everywhere] })),
    ...(includedStatePath ? [{ paths: [includedStatePath], patterns: [...configured, ...caches] }] : []),
  ];
}
