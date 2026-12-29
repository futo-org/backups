import { types } from 'node:util';

export const isError = (value) => types.isNativeError(value) || value instanceof Error;

// There are two classes of each of these names: Jest runs the specs in another realm than Node, and zod throws
// `ZodRealError` while it exports `ZodError`.
const AMBIGUOUS = new Set(['Error', 'TypeError', 'SyntaxError', 'RangeError', 'ZodError']);

// The rest of a socket error depends on the ports and the earlier requests of its connection.
const HIDDEN = new Set(['message', 'name', 'socket']);

// zod does not make `issues` enumerable.
const isHidden = (error, name) => HIDDEN.has(name) || (error.name === 'ZodError' && name === 'issues');

// Nest keeps the second argument of its constructor there, which is {} for `new NotFoundException('…')`.
const isDefaultOption = (error, name) =>
  name === 'options' && error.getResponse && Object.keys(error[name]).length === 0;

const visibleFields = (error) => {
  const names = new Set([...Object.keys(error), 'cause', 'code'].filter((name) => !isHidden(error, name)));
  return [...names].filter((name) => error[name] !== undefined && !isDefaultOption(error, name)).sort();
};

const classOf = ({ constructor }) => (AMBIGUOUS.has(constructor.name) ? constructor.name : constructor);

/** Everything a caller or a log can see of a value, in a form that Jest compares. */
export const portrait = (value, depth = 0) => {
  if (depth > 8) {
    return '…';
  }
  if (isError(value)) {
    const own = Object.fromEntries(visibleFields(value).map((name) => [name, portrait(value[name], depth + 1)]));
    return { class: classOf(value), name: value.name, message: value.message, own };
  }
  if (value instanceof Response) {
    return { response: value.status };
  }
  if (value instanceof URL) {
    return { url: value.href };
  }
  if (value instanceof Headers) {
    return { headers: [...value] };
  }
  if (typeof value === 'function') {
    return 'function';
  }
  if (Array.isArray(value)) {
    return value.map((item) => portrait(item, depth + 1));
  }
  if (types.isMap(value)) {
    return { map: [...value].map(([key, item]) => [key, portrait(item, depth + 1)]) };
  }
  if (types.isSet(value)) {
    return { set: [...value].map((item) => portrait(item, depth + 1)) };
  }
  if (value !== null && typeof value === 'object' && !types.isDate(value) && !ArrayBuffer.isView(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, portrait(item, depth + 1)]));
  }
  return value;
};

export const settle = async (work) => {
  try {
    return { returned: portrait(await work()) };
  } catch (error) {
    return { thrown: portrait(error) };
  }
};
