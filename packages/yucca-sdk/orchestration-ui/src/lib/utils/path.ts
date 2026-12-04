export function commonParent(paths: string[]) {
  if (paths.length <= 1) {
    return paths[0];
  }

  const posix = paths[0].startsWith('/');
  const separator = posix ? '/' : '\\';
  const [first, ...rest] = paths.map((path) =>
    path.split(posix ? '/' : /[\\/]/),
  );
  let depth = 0;
  while (
    depth < first.length &&
    rest.every((segments) => segments[depth] === first[depth])
  ) {
    depth++;
  }

  if (depth === 0) {
    return;
  }

  return depth === 1
    ? first[0] + separator
    : first.slice(0, depth).join(separator);
}
