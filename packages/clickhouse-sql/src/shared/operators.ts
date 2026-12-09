import { BINARY_OPERATORS, UNARY_OPERATORS } from '../../artifacts/operators.ts';
import type { OperatorEntry } from '../../artifacts/operators.ts';

/**
 * ClickHouse operator metadata used by the parser and printer.
 *
 * @module
 */

/** Priority of `::`, `[` and `.`, the postfix operators. */
export const POSTFIX_PRIORITY = 14;

/** Priority of `+` and `-`, where an `INTERVAL` quantity and a `SAMPLE` ratio stop. */
export const ADDITIVE_PRIORITY = 11;

/** Priority of `BETWEEN`, whose bounds bind above the `AND` between them. */
export const BETWEEN_PRIORITY = 7;

/** Priority of the `a ? b : c` conditional. */
export const CONDITIONAL_PRIORITY = 3;

/** Priority of `IN` and the comparison operators. */
export const IN_PRIORITY = 9;

/** Priority of `->`, the lowest of all. */
export const LAMBDA_PRIORITY = 1;

/** The prefix `NOT`. */
export const UNARY_NOT: OperatorEntry = UNARY_OPERATORS.find(
  (entry) => entry.keyword && entry.match === 'NOT',
)!;

/** The prefix `-`. */
export const UNARY_NEGATE: OperatorEntry = UNARY_OPERATORS.find(
  (entry) => !entry.keyword && entry.match === '-',
)!;

/**
 * The spelling the printer uses for each operator function. ClickHouse lists
 * several spellings for some functions; the first is taken, except where a
 * later one reads better. `match` keeps `REGEXP`: every server from 23.x
 * reads it, whereas the `~` spelling is 26.8-only.
 */
const PREFERRED_SPELLING: Readonly<Record<string, string>> = {
  equals: '=',
};

export interface OperatorShape {
  spelling: string;
  priority: number;
  keyword: boolean;
  arity: number;
}

const BINARY_BY_FUNCTION = new Map<string, OperatorShape>();
for (const entry of BINARY_OPERATORS) {
  if (entry.fn === '' || BINARY_BY_FUNCTION.has(entry.fn)) {
    continue;
  }
  BINARY_BY_FUNCTION.set(entry.fn, {
    spelling: PREFERRED_SPELLING[entry.fn] ?? entry.match,
    priority: entry.priority,
    keyword: entry.keyword,
    arity: entry.arity,
  });
}

const UNARY_BY_FUNCTION = new Map<string, OperatorShape>();
for (const entry of UNARY_OPERATORS) {
  if (!UNARY_BY_FUNCTION.has(entry.fn)) {
    UNARY_BY_FUNCTION.set(entry.fn, {
      spelling: entry.match,
      priority: entry.priority,
      keyword: entry.keyword,
      arity: 1,
    });
  }
}

/** The infix or postfix operator a function name spells, if any. */
export function binaryOperator(fn: string): OperatorShape | undefined {
  return BINARY_BY_FUNCTION.get(fn);
}

/** The prefix operator a function name spells, if any. */
export function unaryOperator(fn: string): OperatorShape | undefined {
  return UNARY_BY_FUNCTION.get(fn);
}

/** Functions ClickHouse folds into one n-ary call: `a AND b AND c` is `and(a, b, c)`. */
export const MERGEABLE_FUNCTIONS: ReadonlySet<string> = new Set(
  BINARY_OPERATORS.filter((entry) => entry.type === 'Mergeable').map((entry) => entry.fn),
);

/**
 * The priority the operand at `index` of the infix operator call `name` must
 * bind at. A nested `and` inside an `and` was written in parentheses, since
 * the parser folds an unparenthesised chain into one call; the parentheses
 * come back so the nesting does. Other operators associate to the left.
 */
export function infixOperandPriority(name: string, operator: OperatorShape, index: number): number {
  return index === 0 && !MERGEABLE_FUNCTIONS.has(name) ? operator.priority : operator.priority + 1;
}

/**
 * The prefix operator `operator` applied to `operand`, its operand printed at
 * one above the operator's priority. `- -1` would read as a comment start.
 */
export function prefixOperatorText(operator: OperatorShape, operand: string): string {
  if (operator.keyword) {
    return `${operator.spelling} ${operand}`;
  }
  return operand.startsWith('-')
    ? `${operator.spelling}(${operand})`
    : `${operator.spelling}${operand}`;
}
