import { describeUnkeyable, type KeyText } from './key_text.ts';
import { QueryNodeKeyError } from './query_node_key_error.ts';

/**
 * Writes the key of `value`, an instance of a class other than `Map`, `Set`,
 * and `Date`, as the content of a JSON string. Returns `false` and writes
 * nothing for an instance without a key.
 */
export type InstanceKeyWriter = (text: KeyText, value: object) => boolean;

/** An {@link InstanceKeyWriter} for values that hold no class instances other than `Map`, `Set`, and `Date`. */
export function noInstanceKeys(): boolean {
  return false;
}

/**
 * Writes the key of `value` as a JSON string, in the format of `valueKey`
 * (`query_node_key.ts`). `instance` writes the keys of class instances.
 * Throws {@link QueryNodeKeyError} for functions, symbols, and instances
 * that `instance` refuses.
 */
export function writeDataKeyString(
  text: KeyText,
  value: unknown,
  instance: InstanceKeyWriter,
): void {
  text.ascii('"');
  writeDataKey(text, value, instance);
  text.ascii('"');
}

/** Writes the key of `value` as the content of a JSON string. */
function writeDataKey(text: KeyText, value: unknown, instance: InstanceKeyWriter): void {
  switch (typeof value) {
    case 'string':
      text.stringInString(value);
      return;
    case 'number':
      text.ascii(Object.is(value, -0) ? '-0' : String(value));
      return;
    case 'bigint':
      text.ascii(`${value}n`);
      return;
    case 'boolean':
      text.ascii(value ? 'true' : 'false');
      return;
    case 'undefined':
      text.ascii('undefined');
      return;
    case 'symbol':
    case 'function':
      return unkeyable(value);
    case 'object':
      break;
  }
  if (value === null) {
    text.ascii('null');
    return;
  }
  if (Array.isArray(value)) {
    text.ascii('[');
    for (let index = 0; index < value.length; index++) {
      if (index > 0) {
        text.ascii(',');
      }
      writeDataKey(text, value[index], instance);
    }
    text.ascii(']');
    return;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype === Object.prototype || prototype === null) {
    writeDataFieldsKey(text, value, instance);
    return;
  }
  // `forEach` visits the entries without the entry pair of each iteration step.
  if (value instanceof Map) {
    text.ascii('Map[');
    let first = true;
    (value as Map<unknown, unknown>).forEach((entry, name) => {
      if (!first) {
        text.ascii(',');
      }
      writeDataKey(text, name, instance);
      text.ascii(':');
      writeDataKey(text, entry, instance);
      first = false;
    });
    text.ascii(']');
    return;
  }
  if (value instanceof Set) {
    text.ascii('Set[');
    let first = true;
    (value as Set<unknown>).forEach((entry) => {
      if (!first) {
        text.ascii(',');
      }
      writeDataKey(text, entry, instance);
      first = false;
    });
    text.ascii(']');
    return;
  }
  if (value instanceof Date) {
    text.ascii(`Date(${value.getTime()})`);
    return;
  }
  if (!instance(text, value)) {
    unkeyable(value);
  }
}

/** Writes the key of `value`'s own enumerable properties, in insertion order, as the content of a JSON string. */
export function writeDataFieldsKey(
  text: KeyText,
  value: object,
  instance: InstanceKeyWriter,
): void {
  text.ascii('{');
  let first = true;
  for (const name in value) {
    if (Object.hasOwn(value, name)) {
      if (!first) {
        text.ascii(',');
      }
      text.stringInString(name);
      text.ascii(':');
      writeDataKey(text, (value as Record<string, unknown>)[name], instance);
      first = false;
    }
  }
  text.ascii('}');
}

/** Throws {@link QueryNodeKeyError} for a value without a key. */
export function unkeyable(value: unknown): never {
  throw new QueryNodeKeyError(`A key cannot hold ${describeUnkeyable(value)}.`);
}
