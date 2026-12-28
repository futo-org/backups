export const randomSource = (seed) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pick = (choices) => choices[Math.floor(next() * choices.length)];
  const list = (limit, make) => Array.from({ length: Math.floor(next() * (limit + 1)) }, (_, index) => make(index));
  const partial = (object, chance) => Object.fromEntries(Object.entries(object).filter(() => next() >= chance));
  return { next, pick, list, partial };
};
