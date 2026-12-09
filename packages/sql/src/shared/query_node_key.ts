import { QueryMeasure } from './query_measure.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySyntax } from './query_syntax.ts';
import { unkeyable, writeDataFieldsKey, writeDataKeyString } from './data_key.ts';
import type { KeyText } from './key_text.ts';

/**
 * Returns a key for a value that every process computes alike, apart from
 * the template id in the key of an invocation. A query node, an object node
 * included, keys as its exact key. Plain objects compare by
 * their properties in insertion order, and an `undefined` property differs
 * from a missing one. Arrays, maps, sets, dates, SQL texts, and measures
 * compare by their contents. Throws `QueryNodeKeyError` for functions,
 * symbols, instances of other classes, and nodes without a key.
 */
export function valueKey(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return Object.is(value, -0) ? '-0' : String(value);
    case 'bigint':
      return `${value}n`;
    case 'boolean':
      return value ? 'true' : 'false';
    case 'undefined':
      return 'undefined';
    case 'symbol':
    case 'function':
      return unkeyable(value);
    case 'object':
      break;
  }
  if (value === null) {
    return 'null';
  }
  if (value instanceof QueryNodeBase) {
    return value.exactKey;
  }
  if (Array.isArray(value)) {
    let key = '[';
    for (let i = 0; i < value.length; i++) {
      key += (i === 0 ? '' : ',') + valueKey(value[i]);
    }
    return `${key}]`;
  }
  const prototype = Object.getPrototypeOf(value) as unknown;
  if (prototype === Object.prototype || prototype === null) {
    return fieldsKey(value);
  }
  if (value instanceof QuerySyntax) {
    return `syntax(${JSON.stringify(value.position)},${JSON.stringify(value.text)})`;
  }
  if (value instanceof QueryMeasure) {
    return `measure${fieldsKey(value)}`;
  }
  if (value instanceof Map) {
    let key = 'Map[';
    let first = true;
    for (const [name, entry] of value) {
      key += `${first ? '' : ','}${valueKey(name)}:${valueKey(entry)}`;
      first = false;
    }
    return `${key}]`;
  }
  if (value instanceof Set) {
    let key = 'Set[';
    let first = true;
    for (const entry of value) {
      key += (first ? '' : ',') + valueKey(entry);
      first = false;
    }
    return `${key}]`;
  }
  if (value instanceof Date) {
    return `Date(${value.getTime()})`;
  }
  return unkeyable(value);
}

/** The key of `value`'s own enumerable properties, in insertion order. */
function fieldsKey(value: object): string {
  let key = '{';
  let first = true;
  for (const name in value) {
    if (Object.hasOwn(value, name)) {
      key += `${first ? '' : ','}${JSON.stringify(name)}:${valueKey((value as Record<string, unknown>)[name])}`;
      first = false;
    }
  }
  return `${key}}`;
}

/**
 * Writes the key for `value` as a JSON string without building the key first.
 * Throws the same error as {@link valueKey} for unsupported values.
 */
export function writeValueKeyString(text: KeyText, value: unknown): void {
  writeDataKeyString(text, value, writeQueryInstanceKey);
}

/** Writes the key of a query node, a syntax, or a measure. */
function writeQueryInstanceKey(text: KeyText, value: object): boolean {
  if (value instanceof QueryNodeBase) {
    text.ascii(value.exactKey);
    return true;
  }
  if (value instanceof QuerySyntax) {
    text.ascii('syntax(');
    text.stringInString(value.position);
    text.ascii(',');
    text.stringInString(value.text);
    text.ascii(')');
    return true;
  }
  if (value instanceof QueryMeasure) {
    text.ascii('measure');
    writeDataFieldsKey(text, value, writeQueryInstanceKey);
    return true;
  }
  return false;
}
