import { isAbsolute, relative, resolve, sep } from 'node:path';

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

export const hasExclusions = ({
  excludePaths,
  excludePatterns,
}: {
  excludePaths?: string[];
  excludePatterns?: string[];
}) => (excludePaths?.length ?? 0) + (excludePatterns?.length ?? 0) > 0;

export const escapeGlob = (path: string) => path.replaceAll(/[\\*?[\]{},]/g, String.raw`\$&`);

const atAnyDepth = (path: string) => `**/${escapeGlob(path)}`;

export const toExcludePattern = (pattern: string) => {
  const trimmed = pattern.trim().replace(/(.)\/+$/, '$1');
  if (!trimmed || isAbsolute(trimmed) || trimmed.startsWith('**')) {
    return trimmed;
  }

  return `**/${trimmed}`;
};

export const isWithin = (path: string, root: string) => {
  const fromRoot = relative(resolve(root), resolve(path));
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
};

const namesPathOrAncestor = (directory: string, path: string) =>
  `${resolve(path)}/`.toLowerCase().includes(`/${directory.toLowerCase()}/`);

// FUTO restic keeps an item when any scope containing it keeps it, so every pattern that must apply everywhere is
// repeated in each scope, and backup paths inside an Immich library are left to that library's scope. For the same
// reason this instance's own state cannot be kept by a scope of its own without overriding exclusions of its parents,
// so known directories naming it or a parent are left out instead.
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
  const keepsState = (directory: string) => !includedStatePath || !namesPathOrAncestor(directory, includedStatePath);
  const known = skipKnownDirectories
    ? [
        ...[...KNOWN_CACHE_DIRECTORIES, ...KNOWN_STATE_DIRECTORIES]
          .filter((directory) => keepsState(directory))
          .map((directory) => atAnyDepth(directory)),
        ...(cachePath && !(includedStatePath && isWithin(includedStatePath, cachePath))
          ? [escapeGlob(resolve(cachePath))]
          : []),
      ]
    : [];
  const everywhere = [...configured, ...known];

  const libraryRoots = libraries.flatMap((library) => library.paths);
  const outsideLibraries = paths.filter((path) => !libraryRoots.some((root) => isWithin(path, root)));

  return [
    ...(everywhere.length > 0 ? [{ paths: outsideLibraries, patterns: everywhere }] : []),
    ...libraries.map((library) => ({ paths: library.paths, patterns: [...library.patterns, ...everywhere] })),
  ];
}
