import { InMemoryConversionError } from './in_memory_conversion_error.ts';
import { isJSONObjectNode, type JSONNode } from './in_memory_json_document.ts';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const TWO_POW_63 = 2 ** 63;

const INTEGER_TEXT = /^[+-]?\d+$/;
const DECIMAL_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const NAN_TEXT = /^[+-]?nan(\([A-Za-z0-9_]*\))?$/i;

const SHORT_ESCAPES: Record<number, string> = {
  0x08: '\\b',
  0x09: '\\t',
  0x0a: '\\n',
  0x0c: '\\f',
  0x0d: '\\r',
  0x22: '\\"',
  0x5c: '\\\\',
};

/** Returns `value` as a JSON string using the escapes documented by `json_text`. */
function quoteJSONString(value: string): string {
  let quoted = '"';
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    let escape = SHORT_ESCAPES[code];
    if (escape === undefined) {
      if (code >= 0x20 && code !== 0x2028 && code !== 0x2029) {
        continue;
      }
      escape = `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
    }
    quoted += value.slice(start, i) + escape;
    start = i + 1;
  }
  return `${quoted}${value.slice(start)}"`;
}

/**
 * Returns the node selected by the member keys `keys` under `root`, or
 * `undefined` when a step meets a non-object value or an object without the
 * key.
 */
export function findJSONNode(
  root: JSONNode | undefined,
  keys: readonly string[],
): JSONNode | undefined {
  let node = root;
  for (const key of keys) {
    if (node === undefined || node === null || !isJSONObjectNode(node)) {
      return undefined;
    }
    // The first of several members with the same key.
    const index = node.keys.indexOf(key);
    node = index < 0 ? undefined : node.values[index];
  }
  return node;
}

/**
 * Returns the member of `node` with the key `key`, or `undefined` when `node`
 * is not an object, has no member with the key, or `key` is not a string.
 */
export function jsonMember(node: JSONNode | undefined, key: unknown): JSONNode | undefined {
  if (node === undefined || node === null || typeof key !== 'string' || !isJSONObjectNode(node)) {
    return undefined;
  }
  // The first of several members with the same key.
  const index = node.keys.indexOf(key);
  return index < 0 ? undefined : node.values[index];
}

/** The JSON text of `node` without whitespace; `formatDouble` prints a double. */
function printJSONNode(node: JSONNode, formatDouble: (value: number) => string): string {
  if (node === null) {
    return 'null';
  }
  switch (typeof node) {
    case 'boolean':
    case 'bigint':
      return String(node);
    case 'number':
      return formatDouble(node);
    case 'string':
      return quoteJSONString(node);
  }
  if (!isJSONObjectNode(node)) {
    return `[${node.map((item) => printJSONNode(item, formatDouble)).join(',')}]`;
  }
  const members = node.keys.map(
    (key, index) => `${quoteJSONString(key)}:${printJSONNode(node.values[index]!, formatDouble)}`,
  );
  return `{${members.join(',')}}`;
}

/**
 * Returns the JSON text for `node`. When `unquote` is true, returns string
 * values without quotes and returns NULL for JSON `null`.
 */
export function jsonNodeText(
  node: JSONNode,
  unquote: boolean,
  formatDouble: (value: number) => string,
): string | null {
  if (unquote && (node === null || typeof node === 'string')) {
    return node;
  }
  return printJSONNode(node, formatDouble);
}

/** The element count of an array or the member count of an object, else `null`. */
export function jsonNodeLength(node: JSONNode | undefined): bigint | null {
  if (node === undefined || node === null || typeof node !== 'object') {
    return null;
  }
  return BigInt(isJSONObjectNode(node) ? node.keys.length : node.length);
}

/** A double truncated toward zero, or `null` when the result is outside the `Int64` range. */
function doubleToInt64(value: number): bigint | null {
  return value >= -TWO_POW_63 && value < TWO_POW_63 ? BigInt(Math.trunc(value)) : null;
}

/**
 * Converts `node` with `json_integer`, or returns `null` when conversion
 * fails. Raises for a string that spells NaN when `strings` is `parse`.
 */
export function jsonNodeInteger(
  node: JSONNode | undefined,
  doubles: 'truncate' | 'reject',
  strings: 'parse' | 'reject',
): bigint | null {
  switch (typeof node) {
    case 'bigint':
      return node <= INT64_MAX ? node : null;
    case 'number':
      return doubles === 'truncate' ? doubleToInt64(node) : null;
    case 'string': {
      if (strings === 'reject') {
        return null;
      }
      if (INTEGER_TEXT.test(node)) {
        const value = BigInt(node);
        if (value >= INT64_MIN && value <= INT64_MAX) {
          return value;
        }
      }
      if (DECIMAL_TEXT.test(node)) {
        return doubleToInt64(Number(node));
      }
      if (NAN_TEXT.test(node)) {
        throw new InMemoryConversionError(
          `the JSON string "${node}" spells NaN; ClickHouse converts it to an integer that depends on the server's CPU`,
        );
      }
      return null;
    }
    default:
      return null;
  }
}

/** The `json_boolean` conversion of `node`, or `null` when it does not convert. */
export function jsonNodeBoolean(
  node: JSONNode | undefined,
  integers: 'nonzero' | 'reject',
): boolean | null {
  if (typeof node === 'boolean') {
    return node;
  }
  return typeof node === 'bigint' && integers === 'nonzero' ? node !== 0n : null;
}
