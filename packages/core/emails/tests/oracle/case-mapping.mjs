import { writeFileSync } from 'node:fs';
import { digest } from './oracle.mjs';

const characters = Array.from({ length: 0x110000 }, (_, code) => code)
  .filter((code) => code < 0xd800 || code > 0xdfff)
  .map((code) => String.fromCodePoint(code));
const mapped = (convert) => digest(characters.map(convert).join('\n'));
const expected = [mapped((character) => character.toUpperCase()), mapped((character) => character.toLowerCase())];
writeFileSync(new URL('../fixtures/case-mapping.json', import.meta.url), `${JSON.stringify(expected)}\n`);
