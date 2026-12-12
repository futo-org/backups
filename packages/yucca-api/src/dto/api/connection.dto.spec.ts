import { ConnectionCreateRequestDto, ConnectionUpdateRequestDto } from './connection.dto.js';

const parse = (name: unknown) => ConnectionUpdateRequestDto.schema.safeParse({ name });

describe(ConnectionUpdateRequestDto.name, () => {
  it('trims the name', () => {
    expect(parse('  Family photos  ')).toEqual({ success: true, data: { name: 'Family photos' } });
  });

  it('keeps non-ASCII names', () => {
    expect(parse('Photos de l’été 📷')).toEqual({ success: true, data: { name: 'Photos de l’été 📷' } });
  });

  it.each(['a\u0000b', 'line\nbreak', 'tab\there', 'esc\u001B[31m', 'del\u007F', 'c1\u0085'])(
    'rejects control characters in %j',
    (name) => {
      expect(parse(name).success).toBe(false);
    },
  );

  it.each([undefined, 42, '', '   ', 'x'.repeat(121)])('rejects %j', (name) => {
    expect(parse(name).success).toBe(false);
  });

  it('accepts 120 characters', () => {
    expect(parse('x'.repeat(120)).success).toBe(true);
  });
});

describe(ConnectionCreateRequestDto.name, () => {
  it('rejects control characters in the name', () => {
    expect(ConnectionCreateRequestDto.schema.safeParse({ type: 'restic', name: 'a\u0000b' }).success).toBe(false);
  });
});
