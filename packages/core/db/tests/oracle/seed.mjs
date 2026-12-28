const generator = (seed) => {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const integer = (limit) => Math.floor(next() * limit);
  return { chance: (odds) => next() < odds, integer, pick: (values) => values[integer(values.length)] };
};

const uuid = (random) => {
  const hex = Array.from({ length: 32 }, () => random.integer(16).toString(16)).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
};

const timestamp = (random) => {
  const at = new Date(
    Date.UTC(2025, random.integer(16), 1 + random.integer(28), random.integer(24), random.integer(60)),
  );
  return at.toISOString().replace('Z', random.pick(['000Z', '456Z', '999Z']));
};

const describe = async (sql) => {
  const columns = await sql`
    select c.relname as "table", a.attname as "column", a.attnotnull as "required", t.typname as "type",
           t.typcategory as "category", a.attidentity <> '' or a.attgenerated <> '' as "generated",
           coalesce(pg_get_expr(d.adbin, d.adrelid), '') as "default",
           array(select enumlabel::text from pg_enum where enumtypid = t.oid order by enumsortorder) as "labels"
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid and c.relkind = 'r'
    join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
    join pg_type t on t.oid = a.atttypid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attnum > 0 and not a.attisdropped and c.relname !~ 'kysely_migrations|migration_overrides'
    order by c.relname, a.attnum`;
  const references = await sql`
    select c.conrelid::regclass::text as "table", a.attname as "column", f.relname as "parent", p.attname as "key"
    from pg_constraint c
    join pg_class f on f.oid = c.confrelid
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute p on p.attrelid = c.confrelid and p.attnum = c.confkey[1]
    where c.contype = 'f' order by c.conname`;
  const checks = await sql`
    select r.relname as "table", pg_get_constraintdef(c.oid) as "definition"
    from pg_constraint c join pg_class r on r.oid = c.conrelid where c.contype = 'c' order by c.conname`;
  return { columns, references, checks };
};

const inDependencyOrder = (tables, references) => {
  const ordered = [];
  const visit = (table, trail) => {
    if (ordered.includes(table) || trail.includes(table)) {
      return;
    }
    for (const { parent } of references.filter((reference) => reference.table.replaceAll('"', '') === table)) {
      visit(parent, [...trail, table]);
    }
    ordered.push(table);
  };
  tables.forEach((table) => visit(table, []));
  return ordered;
};

const literals = (checks, table) =>
  checks
    .filter((check) => check.table === table)
    .flatMap(({ definition }) => [...definition.matchAll(/'([^']*)'::text/g)].map(([, literal]) => literal))
    .filter((literal) => !literal.includes('^'));

const scalar = (random, { type, category, labels }, hints) => {
  if (labels.length > 0) return random.pick(labels);
  if (type === 'uuid') return uuid(random);
  if (type === 'bool') return random.chance(0.5);
  if (type === 'jsonb') return random.pick(['{}', '[]', '{"b": 1.50, "a": [null, "x"]}', '"text"', '["feature"]']);
  if (type.startsWith('timestamp')) return timestamp(random);
  if (category === 'N') return random.pick([0, 1, 2, 30, 250, 1000]);
  if (hints.length > 0 && random.chance(0.7)) return random.pick(hints);
  return (
    random.pick(['', 'plain', '0 3 * * *', '0 3 * * 0', '0 3 1 * *']) + random.pick(['', `-${random.integer(1e6)}`])
  );
};

export const seed = async (sql, number, attempts) => {
  const random = generator(number);
  const { columns, references, checks } = await describe(sql);
  const tables = inDependencyOrder([...new Set(columns.map(({ table }) => table))], references);
  let inserted = 0;

  for (const table of tables) {
    const hints = literals(checks, table);
    for (let attempt = 0; attempt < attempts; attempt++) {
      const row = {};
      for (const column of columns.filter((candidate) => candidate.table === table && !candidate.generated)) {
        const reference = references.find(
          (candidate) => candidate.table.replaceAll('"', '') === table && candidate.column === column.column,
        );
        const constant = column.default !== '' && !/now|gen_random|timestamp/.test(column.default);
        if (constant && random.chance(0.3)) continue;
        if (!column.required && random.chance(0.4)) {
          row[column.column] = null;
        } else if (reference) {
          const keys = await sql.unsafe(
            `select "${reference.key}" as key from "${reference.parent}" where "${reference.key}" is not null order by 1`,
          );
          row[column.column] = keys.length === 0 ? null : random.pick(keys).key;
        } else if (column.type.startsWith('_')) {
          row[column.column] = random.pick([[], [uuid(random)], [uuid(random), uuid(random)]]);
        } else {
          row[column.column] = scalar(random, column, hints);
        }
      }
      const names = Object.keys(row);
      const text = Object.values(row).map((value) =>
        value === null ? null : Array.isArray(value) ? `{${value.join(',')}}` : String(value),
      );
      const statement = `insert into "${table}" (${names.map((name) => `"${name}"`).join(', ')})
        values (${names.map((name, index) => `$${index + 1}::text::${typeOf(columns, table, name)}`).join(', ')})`;
      inserted += await sql.unsafe(statement, text).then(
        () => 1,
        () => 0,
      );
    }
  }
  return inserted;
};

const typeOf = (columns, table, name) => {
  const { type } = columns.find((column) => column.table === table && column.column === name);
  return type.startsWith('_') ? `"${type.slice(1)}"[]` : `"${type}"`;
};
