// node tests/oracle/pack-swagger-ui.mjs
// Packs what @nestjs/swagger serves into assets/: the files of swagger-ui-dist, the page and the start script.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import { importFrom, requireFrom, roots } from './apps.mjs';

export const MODIFIED = 1_767_323_045_000;
const assets = join(import.meta.dirname, '../../assets');
const swagger = requireFrom(roots.yucca).resolve('@nestjs/swagger');
const { createRequire } = await import('node:module');
export const directory = createRequire(swagger)('swagger-ui-dist/absolute-path.js')();

const pack = async () => {
  const express = createRequire(requireFrom(roots.yucca).resolve('@nestjs/platform-express'))('express');
  const server = createServer(express().use(express.static(directory)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const names = readdirSync(directory).toSorted();
  const contents = names.map((name) => readFileSync(join(directory, name)));
  const files = [];
  for (const [index, name] of names.entries()) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/${name}`, { method: 'HEAD' });
    files.push([name, contents[index].length, response.headers.get('content-type')]);
  }
  server.close();
  const packed = Buffer.concat([Buffer.from(`${JSON.stringify({ modified: MODIFIED, files })}\n`), ...contents]);
  const params = {
    [constants.BROTLI_PARAM_QUALITY]: 11,
    [constants.BROTLI_PARAM_LGWIN]: 24,
    [constants.BROTLI_PARAM_SIZE_HINT]: packed.length,
  };
  writeFileSync(join(assets, 'swagger-ui.br'), brotliCompressSync(packed, { params }));

  const { buildSwaggerHTML, buildSwaggerInitJS } = await import(join(swagger, '../swagger-ui/index.js'));
  writeFileSync(join(assets, 'swagger-ui.html'), buildSwaggerHTML('{base}', { customSiteTitle: '{title}' }));
  const script = buildSwaggerInitJS({});
  writeFileSync(
    join(assets, 'swagger-ui-init.js'),
    script.replace(/let options = \{.*?\n\};/s, 'let options = {options};'),
  );
};

if (process.argv[1] === import.meta.filename) {
  await pack();
}
