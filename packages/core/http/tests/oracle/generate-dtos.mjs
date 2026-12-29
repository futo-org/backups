// node tests/oracle/generate-dtos.mjs
// Writes tests/contracts/{yucca,orchestration}_dtos.rs and tests/contracts/{api,admin,orchestration}_routes.rs from the
// zod schemas and Nest metadata of the TypeScript applications. Both must be built; YUCCA_API_BUILD points at a build
// outside packages/yucca-api.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { controllersOf, importFrom, loadDtos, roots } from './apps.mjs';

const OUTPUT = join(import.meta.dirname, '../contracts');
const VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
const ARGUMENTS = { 3: 'Body', 4: 'Query', 5: 'Path', 6: 'Header' };

const text = (value) => {
  const body = value.replaceAll(/[\\"]/g, String.raw`\$&`).replaceAll('\n', String.raw`\n`);
  return `"${body.replaceAll(/(.{60,80}? )(?=\S)/g, '$1\\\n')}"`;
};

const value = (input) => {
  if (input === null) {
    return 'JsValue::Null';
  }
  if (typeof input === 'string') {
    return `JsValue::from(${text(input)})`;
  }
  if (typeof input === 'number') {
    return `JsValue::from(${Number.isInteger(input) ? `${input}.0` : input})`;
  }
  if (typeof input === 'boolean') {
    return `JsValue::from(${input})`;
  }
  if (Array.isArray(input)) {
    return `JsValue::Array(vec![${input.map((item) => value(item)).join(', ')}].into())`;
  }
  return `JsValue::from(${object(input)})`;
};

const object = (input) =>
  `JsObject::new()${Object.entries(input)
    .map(([key, item]) => `.with(${text(key)}, ${typeof item === 'string' ? text(item) : value(item)})`)
    .join('')}`;

const constant = (name) => name.replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

const CLOSURES = [
  ['(input) => input.trim()', '.trim()'],
  ['(input) => input.toLowerCase()', '.to_lower_case()'],
  ['(input) => input.toUpperCase()', '.to_upper_case()'],
  ['(value) => !controlCharacter.test(value)', '.refine(closures::has_no_control_character)'],
  ['(value) => value.trim().length > 0', '.refine(closures::is_not_blank)'],
  ['currentRegionCode', '.transform(closures::current_region_code)'],
  ['isCheckoutCountry', '.refine(closures::is_checkout_country)'],
  ['roleIds.length', '.refine(closures::has_offer_target)'],
  ['!o.keepMinimum || o.requiresSubscription', '.refine(closures::keeps_minimum_with_subscription)'],
  ['!o.requiresSubscription && !o.keepMinimum', '.refine(closures::has_one_reward)'],
  ['o.endsAt <= o.creditExpiresAt', '.refine(closures::outlasts_offer)'],
  ['!grant.keepMinimum', '.refine(closures::keeps_minimum_with_subscription)'],
  ["domain.replace(/^@/, '')", '.transform(closures::strip_at)'],
  ['status !== undefined || success !== undefined', '.refine(closures::has_outcome)'],
  ['status: status ?? (success', '.transform(closures::resolve_outcome)'],
  ['isValidSchedule', '.refine(closures::is_valid_schedule)'],
  ['TicketAction.DeleteConnection', '.refine(closures::names_ticket_target)'],
  ['isCronExpression', '.refine(closures::is_cron_expression)'],
];

const closure = (fn) => {
  const source = fn.toString();
  const known = CLOSURES.find(([marker]) => fn.name === marker || source.includes(marker));
  if (!known) {
    throw new Error(`No Rust counterpart for ${fn.name} ${source}`);
  }
  return known[1];
};

const messageOf = (def) => {
  const message = def.error?.({ code: 'custom' });
  return typeof message === 'string' ? `.error(${text(message)})` : '';
};

const FACTORIES = {
  email: 'email()',
  uuid: 'uuid()',
  guid: 'guid()',
  date: 'iso_date()',
};

class Emitter {
  constructor(registry, isoDatetimeToDate) {
    this.registry = registry;
    this.names = new Map(isoDatetimeToDate ? [[isoDatetimeToDate, 'ISO_DATETIME_TO_DATE']] : []);
    this.uses = new Map();
    this.special = isoDatetimeToDate;
  }

  own(schema) {
    return this.registry._map.get(schema);
  }

  children(schema) {
    const def = schema._zod.def;
    const own = Object.values(def.type === 'object' ? def.shape : {});
    const inner = [def.innerType, def.element, def.keyType, def.valueType, def.in, def.out];
    return [schema._zod.parent, ...own, ...(def.options ?? []), ...inner].filter(
      (child) => child?._zod?.def.type && child._zod.def.type !== 'transform',
    );
  }

  count(schema) {
    const seen = this.uses.get(schema) ?? 0;
    this.uses.set(schema, seen + 1);
    if (seen === 0 && schema !== this.special) {
      for (const child of this.children(schema)) {
        this.count(child);
      }
    }
  }

  nameShared() {
    let unnamed = 0;
    const taken = new Set(this.names.values());
    for (const [schema, uses] of this.uses) {
      if (this.names.has(schema) || (uses < 2 && !this.own(schema)?.id)) {
        continue;
      }
      let name = constant(this.own(schema)?.id ?? `Shared${++unnamed}`);
      while (taken.has(name)) {
        name += '_VARIANT';
      }
      taken.add(name);
      this.names.set(schema, name);
    }
  }

  receiver(schema) {
    return this.names.get(schema) ?? this.expression(schema);
  }

  reference(schema) {
    const name = this.names.get(schema);
    return name ? `${name}.clone()` : this.expression(schema);
  }

  check(check) {
    const { def } = check._zod;
    const error = messageOf(def);
    switch (def.check) {
      case 'greater_than': {
        return `${def.inclusive ? `.min(${def.value}.0)` : `.gt(${def.value}.0)`}${error}`;
      }
      case 'less_than': {
        return `${def.inclusive ? `.max(${def.value}.0)` : `.lt(${def.value}.0)`}${error}`;
      }
      case 'min_length': {
        return `.min(${def.minimum}.0)${error}`;
      }
      case 'max_length': {
        return `.max(${def.maximum}.0)${error}`;
      }
      case 'length_equals': {
        return `.length(${def.length}.0)${error}`;
      }
      case 'number_format': {
        return `.integer()${error}`;
      }
      case 'overwrite': {
        return closure(def.tx);
      }
      case 'custom': {
        const path = def.path ? `.error_path([${def.path.map((part) => text(part)).join(', ')}])` : '';
        return `${closure(def.fn)}${error}${path}`;
      }
      case 'string_format': {
        if (def.format === 'regex') {
          return `.regex(r#"${def.pattern.source}"#, "${def.pattern.flags}")${error}`;
        }
      }
    }
    throw new Error(`Unknown check ${def.check} ${def.format}`);
  }

  derived(schema, parent) {
    const added = (schema._zod.def.checks ?? []).slice((parent._zod.def.checks ?? []).length);
    const base = this.receiver(parent);
    if (added.length > 0) {
      return base + added.map((check) => this.check(check)).join('');
    }
    const meta = this.own(schema) ?? {};
    const keys = Object.keys(meta).join();
    if (keys === 'id') {
      return `${base}.id(${text(meta.id)})`;
    }
    return keys === 'description' ? `${base}.describe(${text(meta.description)})` : `${base}.meta(${object(meta)})`;
  }

  shape(def) {
    const entries = Object.entries(def.shape).map(([key, schema]) => `(${text(key)}, ${this.reference(schema)})`);
    const kind = { never: 'strict_object', unknown: 'loose_object', undefined: 'object' }[def.catchall?._zod.def.type];
    if (!kind) {
      throw new Error(`Unknown catchall ${def.catchall._zod.def.type}`);
    }
    return entries.length === 0 ? `${kind}::<&str>([])` : `${kind}([${entries.join(', ')}])`;
  }

  base(schema) {
    const { def } = schema._zod;
    switch (def.type) {
      case 'string': {
        if (def.format === 'url') {
          return def.hostname ? 'http_url()' : 'url()';
        }
        if (def.format === 'datetime') {
          return def.offset ? 'iso_datetime_offset()' : 'iso_datetime()';
        }
        return def.format ? FACTORIES[def.format] : 'string()';
      }
      case 'number': {
        return def.check === 'number_format' ? 'int()' : 'number()';
      }
      case 'boolean':
      case 'unknown':
      case 'any':
      case 'never':
      case 'null':
      case 'date': {
        return `${def.type}()`;
      }
      case 'enum': {
        return `enumeration([${schema.options.map((option) => text(option)).join(', ')}])`;
      }
      case 'literal': {
        return `literal(${value(def.values[0])})`;
      }
      case 'array': {
        return `array(${this.reference(def.element)})`;
      }
      case 'record': {
        return `record(${this.reference(def.keyType)}, ${this.reference(def.valueType)})`;
      }
      case 'object': {
        return this.shape(def);
      }
      case 'union': {
        const options = def.options.map((option) => this.reference(option)).join(', ');
        return def.discriminator
          ? `discriminated_union(${text(def.discriminator)}, [${options}])`
          : `union([${options}])`;
      }
      case 'optional':
      case 'nullable': {
        return `${this.receiver(def.innerType)}.${def.type}()`;
      }
      case 'default': {
        return `${this.receiver(def.innerType)}.default(${value(def.defaultValue)})`;
      }
      case 'pipe': {
        if (def.out._zod.def.type === 'transform') {
          return `${this.receiver(def.in)}${closure(def.out._zod.def.transform)}`;
        }
        if (def.reverseTransform) {
          return 'stringbool()';
        }
        return `${this.receiver(def.in)}.pipe(${this.reference(def.out)})`;
      }
    }
    throw new Error(`Unknown schema ${def.type}`);
  }

  expression(schema) {
    if (schema._zod.parent) {
      return this.derived(schema, schema._zod.parent);
    }
    const { def } = schema._zod;
    const checks = (def.checks ?? []).map((check) => this.check(check)).join('');
    return `${this.base(schema)}${messageOf(def)}${checks}`;
  }

  statics() {
    return [...this.names]
      .map(([schema, name]) => {
        const body = schema === this.special ? 'iso_datetime_to_date()' : this.expression(schema);
        return `pub static ${name}: LazyLock<Schema> = LazyLock::new(${/^\w+\(\)$/.test(body) ? body.slice(0, -2) : `|| ${body}`});`;
      })
      .join('\n\n');
  }
}

const imports = (path, names, body) => {
  const used = names.filter((name) => new RegExp(String.raw`\b${name}\b`).test(body));
  return used.length > 0 ? `use ${path}::{${used.join(', ')}};\n` : '';
};

const writeRust = (name, header, body) => {
  const path = join(OUTPUT, name);
  writeFileSync(path, `${header}\n${body}`);
  execFileSync('rustfmt', ['--edition', '2024', path], { stdio: 'inherit' });
};

const keys = new Map();

const register = (file, name, dto) => {
  keys.set(dto, `${file.replace('.dto.js', '')}/${name}`);
};

const dtoOf = (type) => {
  const key = keys.get(type);
  if (key) {
    return `dto(${text(key)})`;
  }
  const [, origin] = [...keys].find(([dto]) => dto.schema === type.schema && `${dto.name}_Output` === type.name);
  return `dto(${text(origin)}).output()`;
};

const writeDtos = async (app) => {
  const root = roots[app];
  const { globalRegistry } = await importFrom(root, 'zod/v4/core');
  const { isoDatetimeToDate } = app === 'yucca' ? await importFrom(root, '@common/server') : {};
  const emitter = new Emitter(globalRegistry, isoDatetimeToDate);
  const dtos = new Map();
  for (const { file, exports } of await loadDtos(root)) {
    for (const [name, dto] of Object.entries(exports).filter(([, dto]) => dto?.isZodDto)) {
      dtos.set(dto, name);
      register(file, name, dto);
    }
  }
  const known = [...dtos].filter(([dto]) => dto.schema);
  for (const [dto] of known) {
    emitter.count(dto.schema);
  }
  emitter.nameShared();
  const entries = known.map(
    ([dto, name]) =>
      `(${text(keys.get(dto))}, Dto::${dto.codec ? 'codec' : 'new'}(${text(name)}, ${emitter.reference(dto.schema)}))`,
  );
  const statics = emitter.statics();
  writeRust(
    `${app}_dtos.rs`,
    `use std::sync::LazyLock;

use http_server::openapi::Dto;
use http_server::schema::*;
${imports('js_compat', ['JsObject', 'JsValue'], statics)}
use super::closures;
`,
    `${statics}

pub static DTOS: LazyLock<Vec<(&str, Dto)>> = LazyLock::new(|| vec![${entries.join(', ')}]);

pub fn dto(name: &str) -> Dto {
    let found = DTOS.iter().find(|(known, _)| *known == name);
    found.unwrap_or_else(|| panic!("no DTO named {name}")).1.clone()
}
`,
  );
};

const metadata = (key, ...target) => Reflect.getMetadata(key, ...target);
const kindOf = (type) =>
  `ArgumentType::${{ String: 'String', Number: 'Number', Boolean: 'Boolean' }[type.name] ?? 'Object'}`;

const argument = ([key, { index, data }], types) => {
  const kind = ARGUMENTS[key.split(':')[0]];
  const type = types[index];
  if (!kind) {
    return '';
  }
  if (data) {
    return `.argument(Argument::${kind}(${text(data)}, ${kindOf(type)}))`;
  }
  if (!type.isZodDto) {
    return '';
  }
  return `.argument(Argument::${kind === 'Body' ? 'Body' : `${kind}Dto`}(${dtoOf(type)}))`;
};

const declared = ({ name, in: location, required, type, description }) => {
  if (location === 'body') {
    return `.declare_body(${dtoOf(type)})`;
  }
  const base = location === 'path' ? `path(${text(name)})` : `query(${text(name)}, ${required})`;
  const kind = type === String ? '' : `.kind(${kindOf(type)})`;
  return `.declare(DeclaredParameter::${base}${kind}${description ? `.describe(${text(description)})` : ''})`;
};

const response = ([status, { type, isArray, description, ...rest }]) => {
  if (!type) {
    const fields =
      Object.keys(rest).length > 0 && 'content' in rest ? { ...rest, description } : { description, ...rest };
    return `.respond_with(${status}, ResponseDoc::Raw(${object(fields)}))`;
  }
  const dto = dtoOf(type);
  return isArray || description
    ? `.respond_with(${status}, ResponseDoc::Dto { dto: ${dto}, is_array: ${isArray}, description: ${text(description)} })`
    : `.respond(${status}, ${dto})`;
};

const operation = (controller, name, prefix) => {
  const handler = controller.prototype[name];
  const path = metadata('path', handler);
  if (typeof handler !== 'function' || path === undefined) {
    return;
  }
  const method = VERBS[metadata('method', handler)];
  const parts = [prefix, metadata('path', controller), path].map((part) => part.replaceAll(/^\/|\/$/g, ''));
  const pattern = `/${parts.filter(Boolean).join('/')}`;
  if (
    metadata('swagger/apiExcludeController', controller) ||
    metadata('swagger/apiExcludeEndpoint', handler)?.disable
  ) {
    return;
  }
  const types = metadata('design:paramtypes', controller.prototype, name) ?? [];
  const args = Object.entries(metadata('__routeArguments__', controller, name) ?? {}).toReversed();
  const tag = metadata('swagger/apiUseTags', controller)?.[0] ?? controller.name.replace(/Controller$/, '');
  const status = metadata('__httpCode__', handler);
  const about = metadata('swagger/apiOperation', handler);
  return [
    `Operation::new(Method::${method}, ${text(pattern)}, ${text(name)}, ${text(tag)})`,
    status ? `.status(${status})` : '',
    about ? `.about(${object(about)})` : '',
    ...args.map((entry) => argument(entry, types)),
    ...(metadata('swagger/apiParameters', handler) ?? []).map((entry) => declared(entry)),
    ...Object.entries(metadata('swagger/apiResponse', handler) ?? {}).map((entry) => response(entry)),
  ].join('');
};

const writeRoutes = async (role, app) => {
  const operations = [];
  for (const controller of await controllersOf(role)) {
    for (const name of Object.getOwnPropertyNames(controller.prototype)) {
      if (name !== 'constructor') {
        operations.push(operation(controller, name, 'api'));
      }
    }
  }
  const body = operations.filter(Boolean).join(', ');
  const documentation = ['Argument', 'ArgumentType', 'DeclaredParameter', 'Operation', 'ResponseDoc'];
  writeRust(
    `${role}_routes.rs`,
    `use http::Method;
${imports('http_server::openapi', documentation, body)}${imports('js_compat', ['JsObject', 'JsValue'], body)}
use super::${app}_dtos::dto;
`,
    `pub fn operations() -> Vec<Operation> {
    vec![${body}]
}
`,
  );
};

await writeDtos('yucca');
await writeDtos('orchestration');
await writeRoutes('api', 'yucca');
await writeRoutes('admin', 'yucca');
await writeRoutes('orchestration', 'orchestration');
process.exit(0);
