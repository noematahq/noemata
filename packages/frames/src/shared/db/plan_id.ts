import { sha256 } from '@noble/hashes/sha2.js';
import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';
import { PlanValueError } from './plan_id_errors.ts';

const encoder = new TextEncoder();

/** The character codes of the hexadecimal digits. */
const HEX_DIGITS = Array.from('0123456789abcdef', (digit) => digit.charCodeAt(0));
/** The character codes of one plan ID, which {@link planId} writes before it builds the string. */
const ID_CODES: number[] = new Array<number>(32).fill(0);

/**
 * A fixed-length digest of a statement key (`QueryPlan.statementKey`): the
 * first 16 bytes of the SHA-256 of the key's UTF-8 bytes, encoded as 32
 * hexadecimal characters. Statements carry the digest as `plan` in
 * `log_comment` for grouping in `system.query_log`. The statement key holds
 * no value, so one statement run with different values has one ID. The ID
 * is one string built from its digit codes, so it references no longer
 * string.
 */
export function planId(statementKey: string): string {
  const digest = sha256(encoder.encode(statementKey));
  for (let index = 0; index < 16; index++) {
    const byte = digest[index]!;
    ID_CODES[2 * index] = HEX_DIGITS[byte >>> 4]!;
    ID_CODES[2 * index + 1] = HEX_DIGITS[byte & 0xf]!;
  }
  return String.fromCharCode.apply(null, ID_CODES);
}

/**
 * The key of a plan (`QueryPlan.key`): the statement key, followed by a
 * digest of `values`, the value of each position of the statement, when
 * the statement has a position. Values are compared by value: two plans of
 * equal statements with equal values have equal keys in every process.
 */
export function planKey(statementKey: string, values: readonly unknown[]): string {
  if (values.length === 0) {
    return statementKey;
  }
  const bytes = encoder.encode(valueText(values));
  return `${statementKey}.${hashBytes128(bytes, 0, bytes.length)}`;
}

/**
 * Text that is equal for equal values and differs for values of different
 * types: a string is quoted, a bigint ends in `n`, the keys of an object
 * are sorted, and a `Map` or a `Set` lists its entries or elements in
 * iteration order.
 */
function valueText(value: unknown): string {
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
    case 'object':
      break;
    default:
      throw new PlanValueError(typeof value);
  }
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(valueText).join(',')}]`;
  }
  if (value instanceof Date) {
    return `D${value.getTime()}`;
  }
  if (value instanceof Map) {
    return `M[${[...value].map(([key, entry]) => `${valueText(key)}:${valueText(entry)}`).join(',')}]`;
  }
  if (value instanceof Set) {
    return `S[${[...value].map(valueText).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((name) => `${JSON.stringify(name)}:${valueText(record[name])}`)
    .join(',')}}`;
}
