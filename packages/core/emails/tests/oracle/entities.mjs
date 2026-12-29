import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const resolve = (from, name) => pathToFileURL(createRequire(from).resolve(name));
const server = resolve(new URL('../../../../emails/package.json', import.meta.url), '@better-svelte-email/server');
const parser = resolve(resolve(server, 'html-to-text'), 'htmlparser2');
const { htmlDecodeTree } = await import(resolve(parser, 'entities/decode'));

writeFileSync(
  new URL('../../assets/entities.trie', import.meta.url),
  Buffer.from(Uint16Array.from(htmlDecodeTree).buffer),
);
