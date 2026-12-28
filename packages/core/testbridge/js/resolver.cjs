const path = require('node:path');

const { moduleRoot, rebased, redirects } = require(process.env.TESTBRIDGE_PLAN);

const ORIGINAL = '@ts-original/';
const ORACLE = '@oracle/';

const isOutside = (directory) => rebased.some((root) => directory === root || directory.startsWith(`${root}/`));

module.exports = (request, options) => {
  if (request.startsWith(ORIGINAL)) {
    return path.join('/', request.slice(ORIGINAL.length));
  }
  if (request.startsWith(ORACLE)) {
    return path.join(moduleRoot, request.slice(ORACLE.length));
  }
  const isBare = !request.startsWith('.') && !path.isAbsolute(request);
  const basedir = isBare && options.basedir && isOutside(options.basedir) ? moduleRoot : options.basedir;
  const resolved = options.defaultResolver(request, { ...options, basedir });
  return redirects[resolved] ?? resolved;
};
