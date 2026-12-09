import { KeyText } from '../key_text.ts';
import { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import type { InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryExpression, InMemoryLiteralValue } from './query_plan.ts';

const COMMA = ','.charCodeAt(0);
const COLON = ':'.charCodeAt(0);
const CHILD = '@'.charCodeAt(0);
const NUMBER = '#'.charCodeAt(0);
const BIGINT = '!'.charCodeAt(0);

/** Writes instruction texts. */
const writer = new KeyText();

/**
 * Returns a key per instruction value, including typed expressions and
 * aggregate descriptors. A key hashes the value's own fields, with each
 * child object written as its key, so equal values get equal keys in every
 * process. Object properties compare without regard to their order. The
 * returned function retains each object it hashes and reuses its key on
 * later calls. A fragment's typed code keeps its own key, which every
 * identity reuses. A literal is written without its id, so equal constants
 * of different nodes get equal keys.
 */
export function createInMemoryValueIdentity(): (value: object) => string {
  const keys = new Map<object, string>();
  // Tags distinguish child keys and numeric types from JSON-quoted strings and other scalars.
  function writeValue(text: KeyText, value: unknown): void {
    switch (typeof value) {
      case 'object':
        if (value === null) {
          text.ascii('null');
        } else {
          text.byte(CHILD);
          text.ascii(identify(value));
        }
        return;
      case 'string':
        text.string(value);
        return;
      case 'number':
        text.byte(NUMBER);
        text.ascii(Object.is(value, -0) ? '-0' : String(value));
        return;
      case 'bigint':
        text.byte(BIGINT);
        text.ascii(String(value));
        return;
      case 'boolean':
        text.ascii(value ? 'true' : 'false');
        return;
      case 'undefined':
        text.ascii('undefined');
        return;
      default:
        text.ascii('null');
    }
  }
  function writeArray(text: KeyText, value: readonly unknown[]): void {
    for (let index = 0; index < value.length; index++) {
      if (index > 0) {
        text.byte(COMMA);
      }
      if (index in value) {
        writeValue(text, value[index]);
      } else {
        text.ascii('null');
      }
    }
  }
  function writeObject(text: KeyText, value: Record<string, unknown>): void {
    const names = Object.keys(value).sort();
    for (let index = 0; index < names.length; index++) {
      const name = names[index]!;
      if (index > 0) {
        text.byte(COMMA);
      }
      text.string(name);
      text.byte(COLON);
      if (name === 'literal') {
        const { id: _id, ...literal } = value[name] as InMemoryLiteralValue;
        writeValue(text, literal);
      } else {
        writeValue(text, value[name]);
      }
    }
  }
  function hashObject(value: object): string {
    return writer.hashPayload('object', writeObject, value as Record<string, unknown>);
  }
  function identify(value: object): string {
    if (value instanceof InMemoryFragmentCode) {
      return value.key(hashObject);
    }
    let key = keys.get(value);
    if (key === undefined) {
      key = Array.isArray(value)
        ? writer.hashPayload('array', writeArray, value)
        : hashObject(value);
      keys.set(value, key);
    }
    return key;
  }
  return identify;
}

/** The key that a function of {@link inMemoryInstructionKey} returns for an operand. */
export type InMemoryOperandKey = (operand: InMemoryExpression<number>) => string;

/**
 * The fields of an instruction that hold an operand or a list of operands.
 * A field that holds an operand under another name is written field by
 * field, which gives equal operands equal keys as well, but its column reads
 * are not visited by `visitColumnReads`, so every operand field of an
 * instruction is named here.
 */
export const OPERAND_FIELDS: ReadonlySet<string> = new Set([
  'expression',
  'left',
  'right',
  'source',
  'needle',
  'replacement',
  'prefix',
  'document',
  'operand',
  'otherwise',
  'when',
  'then',
  'expressions',
  'arguments',
  'elements',
  'arrays',
  'keys',
  'items',
  'lookup',
]);

/**
 * The key of the instruction `expression`, written from its kind, its own
 * fields and the key that `operand` returns for each operand, without
 * hashing. A column is keyed by its position, a parameter by its index, a
 * literal by {@link inMemoryLiteralKey}, and a fragment use by the id of its
 * code and its arguments. Equal instructions get equal keys when `operand`
 * returns equal keys for equal operands. `operand` returns either an
 * instruction key or a key that starts with `#`, so the two never collide.
 * Equal instructions whose fields were created in a different order get
 * different keys.
 */
export function inMemoryInstructionKey(
  expression: InMemoryExpression<number>,
  operand: InMemoryOperandKey,
): string {
  if ('column' in expression) {
    return `$${expression.column.ref}`;
  }
  if ('parameter' in expression) {
    return `?${expression.parameter.index}`;
  }
  if ('literal' in expression) {
    return inMemoryLiteralKey(expression.literal);
  }
  if ('fragment' in expression) {
    const { code, arguments: operands } = expression.fragment;
    let key = `&${code.id}(`;
    for (let index = 0; index < operands.length; index++) {
      key += (index === 0 ? '' : ',') + operand(operands[index]!);
    }
    return `${key})`;
  }
  let key = '';
  for (const kind in expression) {
    key = kind + recordKey((expression as Record<string, object>)[kind]!, operand);
  }
  return key;
}

/**
 * The key of a literal: `@` and the id the planner gave its constant, or `=`
 * and its value for a literal without one.
 */
export function inMemoryLiteralKey(literal: InMemoryLiteralValue): string {
  return literal.id === null ? `=${scalarKey(literal.value)}` : `@${literal.id}`;
}

function scalarKey(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'number':
      return `n${Object.is(value, -0) ? '-0' : value}`;
    case 'bigint':
      return `b${value}`;
    case 'boolean':
      return value ? 't' : 'f';
    case 'undefined':
      return 'u';
    case 'object':
      if (value === null) {
        return 'z';
      }
  }
  throw new TypeError(`An in-memory instruction holds a ${typeof value} field`);
}

function recordKey(record: object, operand: InMemoryOperandKey): string {
  let key = '{';
  for (const name in record) {
    const value = (record as Record<string, unknown>)[name];
    key += `${name}:${OPERAND_FIELDS.has(name) ? operandsKey(value, operand) : fieldKey(value, operand)};`;
  }
  return `${key}}`;
}

function operandsKey(value: unknown, operand: InMemoryOperandKey): string {
  if (value === null) {
    return 'z';
  }
  if (!Array.isArray(value)) {
    return operand(value as InMemoryExpression<number>);
  }
  let key = '[';
  for (let index = 0; index < value.length; index++) {
    key += (index === 0 ? '' : ',') + operandsKey(value[index], operand);
  }
  return `${key}]`;
}

function fieldKey(value: unknown, operand: InMemoryOperandKey): string {
  if (typeof value !== 'object' || value === null) {
    return scalarKey(value);
  }
  if (Array.isArray(value)) {
    let key = '[';
    for (let index = 0; index < value.length; index++) {
      key += (index === 0 ? '' : ',') + fieldKey(value[index], operand);
    }
    return `${key}]`;
  }
  return 'nullable' in value ? valueTypeKey(value as InMemoryValueType) : recordKey(value, operand);
}

/** The key of a value type, such as `i64s?` for a nullable `Int64`. */
function valueTypeKey(type: InMemoryValueType): string {
  const { value } = type;
  let key: string;
  if ('integer' in value) {
    key = `i${value.integer.bits}${value.integer.signed ? 's' : 'u'}`;
  } else if ('float' in value) {
    key = `f${value.float.bits}`;
  } else if ('string' in value) {
    key = 's';
  } else if ('boolean' in value) {
    key = 'b';
  } else if ('temporal' in value) {
    const { timezone } = value.temporal;
    key = timezone === undefined ? 't' : `t${JSON.stringify(timezone)}`;
  } else if ('list' in value) {
    key = `l(${valueTypeKey(value.list.element)})`;
  } else if ('map' in value) {
    key = `m(${valueTypeKey(value.map.key)},${valueTypeKey(value.map.value)})`;
  } else {
    key = 'z';
  }
  return type.nullable ? `${key}?` : `${key}!`;
}

/**
 * Whether the instructions `a` and `b` are equal apart from their operands:
 * the same kind and equal fields, where each operand field of one holds an
 * operand, `null` or a list of the same length as the other's. The operands
 * themselves are not compared; a caller compares them by what they read.
 */
export function equalInstructionFields<C>(
  a: InMemoryExpression<C>,
  b: InMemoryExpression<C>,
): boolean {
  for (const kind in a) {
    return (
      kind in b &&
      equalRecords((a as Record<string, object>)[kind]!, (b as Record<string, object>)[kind]!)
    );
  }
  return false;
}

function equalRecords(a: object, b: object): boolean {
  let names = 0;
  for (const name in a) {
    names++;
    if (!(name in b)) {
      return false;
    }
    const left = (a as Record<string, unknown>)[name];
    const right = (b as Record<string, unknown>)[name];
    if (
      OPERAND_FIELDS.has(name) ? !sameOperandShape(left, right) : !equalFieldValues(left, right)
    ) {
      return false;
    }
  }
  for (const _name in b) {
    names--;
  }
  return names === 0;
}

function sameOperandShape(left: unknown, right: unknown): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  if (!Array.isArray(left)) {
    return !Array.isArray(right);
  }
  if (!Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index++) {
    if (!sameOperandShape(left[index], right[index])) {
      return false;
    }
  }
  return true;
}

function equalFieldValues(left: unknown, right: unknown): boolean {
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return Object.is(left, right);
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index++) {
      if (!equalFieldValues(left[index], right[index])) {
        return false;
      }
    }
    return true;
  }
  return !Array.isArray(right) && equalRecords(left, right);
}
