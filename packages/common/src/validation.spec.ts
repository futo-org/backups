import { describe, expect, it } from 'vitest';
import { singleLineText } from './validation.js';

describe('singleLineText', () => {
  it('trims surrounding whitespace', () => {
    expect(singleLineText.parse('  Family photos \n')).toBe('Family photos');
  });

  it('keeps printable unicode', () => {
    expect(singleLineText.parse('Café 📷 ノート')).toBe('Café 📷 ノート');
  });

  it.each(['a\u0000b', 'a\nb', 'a\tb', 'a\u001Bb', 'a\u007Fb', 'a\u0085b', 'a\u009Fb'])(
    'rejects control characters in %j',
    (value) => {
      expect(singleLineText.safeParse(value).success).toBe(false);
    },
  );

  it('composes with length bounds', () => {
    const schema = singleLineText.min(1).max(3);
    expect(schema.safeParse('   ').success).toBe(false);
    expect(schema.safeParse('abcd').success).toBe(false);
    expect(schema.parse(' abc ')).toBe('abc');
  });
});
