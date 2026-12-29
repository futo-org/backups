const JWT = String.raw`\beyJ[\w-]+\.[\w-]+\.[\w-]*`;
const UUID = String.raw`\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b`;
const ISO_TIME = String.raw`\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d(?::?\d\d)?)?`;
const HTTP_TIME = String.raw`\b[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT\b`;
const EPOCH = String.raw`\b1[6-9]\d{8}(?:\d{3})?\b`;
const TOKEN = String.raw`(?<![\w-])(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}(?![\w-])`;
/** Svelte marks what it did not escape with a hash of it, and a campaign with fields for names holds random text then. */
const HASH = '<!--[a-z0-9]{1,7}-->';
const CANDIDATES = new RegExp(
  `(?<jwt>${JWT})|(?<uuid>${UUID})|(?<iso>${ISO_TIME})|(?<http>${HTTP_TIME})|(?<epoch>${EPOCH})|(?<token>${TOKEN})|(?<hash>${HASH})`,
  'g',
);
/** How the ids start that a test gives its rows, and that are the same in both versions. */
export const SEEDED = '5eed';
const CLOCK_TOLERANCE_MS = 15_000;

const kindOf = ({ groups }) => Object.keys(groups).find((name) => groups[name] !== undefined);

const timeOf = (kind, text) => {
  if (kind === 'epoch') {
    return Number(text) * (text.length === 10 ? 1000 : 1);
  }
  return kind === 'iso' || kind === 'http' ? Date.parse(text) : undefined;
};

const shapeOf = (time) => time.replace(/\.\d+/, '').length;

const decodeJwt = (token) => {
  const [header, payload, signature] = token.split('.');
  return [header, payload]
    .map((part) => Buffer.from(part, 'base64url').toString())
    .concat(String(signature.length))
    .join('.');
};

/**
 * Pairs the values that two runs draw at random or read from the clock. A pair stays a pair: an id that means one row on
 * the left has to mean the same row on the right in every later answer. A value that both runs have used is not random.
 * All other text has to be equal.
 */
export class Correspondence {
  #left = new Map();
  #right = new Map();
  #seen = [new Set(), new Set()];
  #count = 0;

  /** Text that is known to differ, such as the address of a server. */
  constructor(names = {}) {
    this.names = names;
  }

  #pair(kind, left, right) {
    const known = this.#left.get(left);
    if (known !== undefined || this.#right.has(right)) {
      return known === this.#right.get(right) ? known : undefined;
    }
    if (this.#seen[1].has(left) || this.#seen[0].has(right)) {
      return;
    }
    const name = `<${kind} ${++this.#count}>`;
    this.#left.set(left, name);
    this.#right.set(right, name);
    return name;
  }

  #replacement(kind, left, right) {
    if (kind === 'jwt') {
      const [first, second] = this.align(decodeJwt(left), decodeJwt(right));
      return first === second ? `<jwt ${first}>` : undefined;
    }
    const [first, second] = [left, right].map((text) => timeOf(kind, text));
    if (first !== undefined) {
      return Math.abs(first - second) <= CLOCK_TOLERANCE_MS && shapeOf(left) === shapeOf(right) ? '<now>' : undefined;
    }
    return kind === 'hash' || left.length === right.length ? this.#pair(kind, left, right) : undefined;
  }

  /** Both texts with every matching pair replaced by one name, so that what still differs is a difference. */
  align(left, right) {
    const texts = [left, right].map((text, side) =>
      Object.entries(this.names).reduce((named, [name, values]) => named.replaceAll(values[side], `<${name}>`), text),
    );
    const [first, second] = texts.map((text) => [...text.matchAll(CANDIDATES)]);
    for (const [side, matches] of [first, second].entries()) {
      matches.forEach(([value]) => this.#seen[side].add(value));
    }
    if (first.length !== second.length) {
      return texts;
    }
    const names = first.map((match, index) => {
      const other = second[index];
      const kind = kindOf(match);
      return match[0] === other[0] || kind !== kindOf(other) ? undefined : this.#replacement(kind, match[0], other[0]);
    });
    return [first, second].map((matches, side) => {
      let end = 0;
      const parts = matches.flatMap((match, index) => {
        const before = texts[side].slice(end, match.index);
        end = match.index + match[0].length;
        return [before, names[index] ?? match[0]];
      });
      return [...parts, texts[side].slice(end)].join('');
    });
  }
}

const timesIn = (text) =>
  [...text.matchAll(CANDIDATES)].flatMap((match) => timeOf(kindOf(match), match[0]) ?? []).join(' ');

/**
 * The order of rows and concurrent requests can depend on random values, so it is the one of the text without them, and
 * of the times in it if that is the same.
 */
export const byFixedText = (texts) => {
  const fixed = (text) => text.replaceAll(CANDIDATES, (value) => (value.startsWith(SEEDED) ? value : ''));
  return texts.toSorted(
    (left, right) => fixed(left).localeCompare(fixed(right)) || timesIn(left).localeCompare(timesIn(right)),
  );
};
