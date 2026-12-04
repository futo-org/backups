import { z } from 'zod';

export const isoDatetimeToDate = z
  .codec(z.iso.datetime({ offset: true }), z.date(), {
    decode: (isoString) => new Date(isoString),
    encode: (date) => date.toISOString(),
  })
  .meta({ example: '2024-01-01T00:00:00.000Z' });

const controlCharacter = /\p{Cc}/u;

export const singleLineText = z
  .string()
  .trim()
  .refine((value) => !controlCharacter.test(value), 'Must not contain control characters');
