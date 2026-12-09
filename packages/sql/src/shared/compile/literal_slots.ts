import type { QueryLiteral, QueryLogicalType } from '../query_node.ts';
import type { QuerySlotNode } from '../query_slot_node.ts';

/**
 * The logical type of the parameter that a literal slot value in an
 * expression position binds as, by slot kind. A null slot has none. A number
 * binds the literal's text. A rendering writes it into the text as the
 * literal prints; the text of a plan's statement holds a placeholder, and the
 * driver writes the text in its place when it sends the statement, so the
 * declared type does not reach the database.
 */
const LITERAL_SLOT_TYPES: Readonly<Record<string, QueryLogicalType>> = {
  number: 'float64',
  string: 'string',
  bool: 'bool',
};

/** A decimal number with an optional minus sign, fraction and exponent. */
const DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * The logical type that the value of `slot` binds as when the slot has a
 * literal kind (`number`, `string` or `bool`), and `undefined` for any other
 * slot.
 */
export function literalSlotType(slot: QuerySlotNode): QueryLogicalType | undefined {
  const { types } = slot.body;
  return typeof types === 'string' && Object.hasOwn(LITERAL_SLOT_TYPES, types)
    ? LITERAL_SLOT_TYPES[types]
    : undefined;
}

/**
 * Whether `text` is a decimal number with an optional minus sign, fraction
 * and exponent: the number text that a slot of kind `number` binds, and
 * that a dialect's driver may write into the statement text as a number.
 */
export function isNumberText(text: string): boolean {
  return DECIMAL.test(text);
}

/**
 * The value that `literal` binds as in a literal slot, or `undefined` when
 * it cannot bind: a `NULL`, and number text other than a decimal
 * ({@link isNumberText}), such as `inf` or a hexadecimal number, which is
 * neither printed as a bound value nor inlined at execution. A number binds
 * as its text. A dialect's printer gives a negative number the parentheses
 * that its literal takes as an operand of a tighter operator.
 */
export function literalSlotValue(literal: QueryLiteral): string | boolean | undefined {
  if ('number' in literal) {
    return isNumberText(literal.number.text) ? literal.number.text : undefined;
  }
  if ('string' in literal) {
    return literal.string.value;
  }
  return 'bool' in literal ? literal.bool.value : undefined;
}
