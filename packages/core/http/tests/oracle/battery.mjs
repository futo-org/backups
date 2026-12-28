export const battery = (z) => {
  const base = z.object({ a: z.string(), b: z.number().optional(), c: z.boolean().default(true) });
  const level = z.enum(['low', 'mid', 'high']);
  const upper = z.codec(z.string(), z.string(), {
    decode: (value) => value.toUpperCase(),
    encode: (value) => value.toLowerCase(),
  });
  return {
    string: z.string(),
    stringBounds: z.string().min(2).max(4),
    stringLength: z.string().length(3, 'three letters'),
    stringNonempty: z.string().nonempty(),
    stringAffixes: z.string().startsWith('ab').endsWith('yz').includes('-'),
    stringAbort: z
      .string()
      .min(3, { abort: true })
      .regex(/^[a-z]+$/),
    stringCases: z.string().trim().toUpperCase().max(5),
    stringOptions: z.string({ error: 'Name is required' }).min(1, { error: 'Name is empty' }),
    email: z.email(),
    emailMessage: z.email('Enter an email'),
    uuid: z.uuid(),
    guid: z.guid(),
    url: z.url(),
    httpUrl: z.httpUrl(),
    isoDate: z.iso.date(),
    isoDatetime: z.iso.datetime(),
    isoDatetimeOffset: z.iso.datetime({ offset: true }),
    number: z.number(),
    numberBounds: z.number().gt(1).lt(10),
    numberInclusive: z.number().min(-1).max(1.5),
    numberMultiple: z.number().multipleOf(0.1),
    integerMultiple: z.int().multipleOf(5),
    numberInt: z.number().int().positive(),
    int: z.int().nonnegative(),
    boolean: z.boolean(),
    null: z.null(),
    unknown: z.unknown(),
    any: z.any(),
    never: z.never(),
    date: z.date(),
    coerceString: z.coerce.string().min(1),
    coerceNumber: z.coerce.number().int().min(0).max(100),
    coerceNumberDefault: z.coerce.number().default(5),
    coerceBoolean: z.coerce.boolean(),
    stringbool: z.stringbool(),
    enumeration: level,
    enumExclude: level.exclude(['mid']),
    enumExtract: level.extract(['mid']),
    enumMessage: z.enum(['a', 'b'], 'Pick a or b'),
    literal: z.literal('x'),
    literals: z.literal(['x', 2, true, null]),
    array: z.array(z.number()).min(1).max(3),
    arrayLength: z.string().array().length(2),
    arrayNonempty: z.array(z.string().optional()).nonempty(),
    object: base,
    strictObject: base.strict(),
    looseObject: base.loose(),
    catchall: base.catchall(z.number()),
    pick: base.pick({ a: true, c: true }),
    omit: base.omit({ a: true }),
    partial: base.partial(),
    partialKeys: base.partial({ a: true }),
    extend: base.extend({ b: z.string(), d: z.null().optional() }),
    nested: z.object({ list: z.array(base), one: base.nullable() }),
    record: z.record(z.string(), z.number()),
    recordKeys: z.record(z.string().regex(/^[a-z]$/), z.number()),
    recordNumeric: z.record(z.number(), z.string()),
    recordEnum: z.record(level, z.number()),
    union: z.union([z.string().min(2), z.number(), base]),
    unionObjects: z.union([z.object({ a: z.string() }), z.object({ b: z.number() })]),
    unionTransform: z.union([z.string().transform((value) => ({ text: value })), z.number()]),
    discriminated: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('one'), a: z.string() }),
      z.strictObject({ kind: z.enum(['two', 'three']), b: z.number() }),
    ]),
    optional: z.string().optional(),
    nullable: z.string().min(2).nullable(),
    nullish: z.number().nullish(),
    default: z.string().min(3).default('ab'),
    prefault: z.string().trim().prefault(' ab '),
    nonoptional: z.object({ a: z.string().optional().nonoptional() }),
    readonly: z.object({ a: z.string() }).readonly(),
    optionalDefault: z.object({ a: z.string().optional().default('x'), b: z.string().default('y').optional() }),
    transformPipe: z
      .string()
      .transform((value) => value.length)
      .pipe(z.number().min(2)),
    refine: z.string().refine((value) => value !== 'bad', 'No bad'),
    refineChain: z
      .string()
      .min(2)
      .refine((value) => value !== 'b', { message: 'first', abort: true })
      .refine((value) => value !== 'b', 'second'),
    refinePath: z
      .object({ a: z.string(), b: z.string() })
      .refine(({ a, b }) => a === b, { message: 'Must match', path: ['b'] }),
    superRefine: z.object({ a: z.string().optional(), b: z.string().optional() }).superRefine((value, context) => {
      if (!value.a) {
        context.addIssue({ code: 'custom', path: ['a'], message: 'a is needed' });
      }
      if (!value.b) {
        context.addIssue({ code: 'custom', message: 'b is needed' });
      }
    }),
    codec: upper,
    codecNested: z.object({ code: upper, list: z.array(upper).optional(), other: upper.nullable() }),
    described: z.object({ a: z.string().describe('An a').optional(), b: z.int().meta({ example: 3 }) }).meta({
      id: 'Described',
      title: 'Titled',
    }),
  };
};
