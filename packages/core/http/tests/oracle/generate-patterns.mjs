// node tests/oracle/generate-patterns.mjs > tests/fixtures/patterns.jsonl
import { random } from './inputs.mjs';

const PATTERNS = [
  [/^\d+$/, '0129'],
  [/^\D\w\W\s\S$/, 'a1 _-\u0085\uFEFF\u2028\u0661é'],
  [/^[\d\s.-]+$/, '1 .-a\u00A0'],
  [/^[^\W\d]+$/, 'aZ_1é-'],
  [/^.{2,3}$/, 'a\n\r\u2028é\u{1F600}'],
  [/^.{2,3}$/u, 'a\né\u{1F600}'],
  [/\p{Cc}/u, 'a\n\u0085\u007F\u200B'],
  [/^[A-Z0-9-]{3,6}$/, 'AZ09-a_'],
  [/^\d+\s*(ms|s|m|h|d|w|y)$/i, '12 mshdMSyx'],
  [/^(sk|rk)_(test|live)_/, 'skr_teliv'],
  [/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, '0123459:-'],
  [/^[a-z0-9][a-z0-9_-]{0,62}$/, 'az09_-A'],
  [/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'az0-.é'],
  [/^(?:[a-z](?:[a-z-]*[a-z])?\.)+(?!com$)[a-z]{2,}$/, 'com.-'],
  [/\bfoo\b|\Bba\u0072/, 'fobar é-'],
  [/^[[&&~~a]+$/, '[&~ab'],
  [/^@/, '@a'],
  [/^\/a\.b\$\{x\}$/, '/a.b${x}'],
  [/^[\u0061-\x63\t]+$/, 'abcd\t'],
];
const EXAMPLES = [
  '23:59-00:15',
  'sk_test_x',
  '15 ms',
  'example.com',
  'sub-1.example.io',
  '/a.b${x}',
  'a foo b',
  'xbar',
  'a_- b',
  'é1-\u00A0x',
];

const { below, chance, pick } = random(5);

const mutate = (text, letters) => {
  const characters = [...text];
  for (let edits = below(4); edits > 0; edits--) {
    characters.splice(below(characters.length + 1), below(2), pick(letters));
  }
  return characters.join('');
};

for (const [pattern, alphabet] of PATTERNS) {
  const letters = [...alphabet];
  const texts = Array.from({ length: 150 }, () =>
    chance(0.4) ? mutate(pick(EXAMPLES), letters) : Array.from({ length: below(8) }, () => pick(letters)).join(''),
  );
  const cases = [...new Set(texts)].map((text) => [text, pattern.test(text)]);
  console.log(JSON.stringify([pattern.source, pattern.flags, cases]));
}
