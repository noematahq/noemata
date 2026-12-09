import { describe } from '@noemata/table/describe.ts';
import { Row } from '@noemata/table/row.ts';
import { Scalar } from '@noemata/table/scalar.ts';
import { Table } from '@noemata/table/table.ts';
import type { ExprCaseCondition } from '@noemata/frames-schema/blocks/nodes/expressions/case/case_schema.ts';
import { ExprCaseValueError } from './case_errors.ts';

/** A value `@expr/case` matches: a scalar, or `null` for a null value or no value. */
export type CaseValue = string | number | bigint | boolean | null;

/**
 * The value `@expr/case` matches for a value of `from`. A `Row` with one cell,
 * a `Table` with one column and one row, and an array or typed array with at
 * most one item give that cell or item. A `Table` without rows, an array
 * without items, `null`, and `undefined` give `null`. Throws
 * {@link ExprCaseValueError} when a row, array, or table has too many cells,
 * items, or rows, or when the value is another object.
 */
export function caseValue(value: unknown): CaseValue {
  if (value === null || value === undefined) {
    return null;
  }
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'bigint':
    case 'boolean':
      return value;
  }
  if (value instanceof Scalar) {
    return caseValue(value.value);
  }
  if (value instanceof Row) {
    if (value.length !== 1) {
      throw new ExprCaseValueError(`expected a row with one cell, got ${value.length} cells.`);
    }
    return caseValue(value.tryGet(value.names[0]));
  }
  if (Array.isArray(value) || isTypedArray(value)) {
    if (value.length > 1) {
      throw new ExprCaseValueError(`expected at most one item, got ${value.length}.`);
    }
    return value.length === 0 ? null : caseValue(value[0]);
  }
  if (value instanceof Table) {
    if (value.numCols !== 1) {
      throw new ExprCaseValueError(
        `expected a table with one column, got ${value.numCols} columns; select a column with \`@expr/get\`.`,
      );
    }
    if (value.numRows > 1) {
      throw new ExprCaseValueError(`expected a table with at most one row, got ${value.numRows}.`);
    }
    return value.numRows === 0 ? null : caseValue(value.getChildAt(0).raw(0));
  }
  throw new ExprCaseValueError(
    `expected a scalar, a row with one cell, an array with at most one item, or a table with one column and at most one row, ` +
      `got ${describe(value)}.`,
  );
}

/**
 * The lookup keys `value` matches, most specific first. ClickHouse surfaces
 * booleans as `UInt8` 0/1, so a numeric 0/1 also matches a `'false'`/`'true'`
 * key, and a boolean also matches `'0'`/`'1'`. A string matches only its own
 * text. `null` matches no key.
 */
export function caseKeys(value: CaseValue): string[] {
  if (value === null) {
    return [];
  }
  if (typeof value === 'boolean') {
    return value ? ['true', '1'] : ['false', '0'];
  }
  const key = String(value);
  if (typeof value === 'string') {
    return [key];
  }
  if (key === '0') {
    return ['0', 'false'];
  }
  if (key === '1') {
    return ['1', 'true'];
  }
  return [key];
}

/**
 * Whether `condition` holds for a `from` value. `empty` tests the value
 * directly; other conditions convert it with {@link caseValue} when needed.
 */
export function caseConditionHolds(condition: ExprCaseCondition, value: unknown): boolean {
  let scalar: { value: CaseValue; keys: string[] } | undefined;
  const read = () => {
    if (scalar === undefined) {
      const matched = caseValue(value);
      scalar = { value: matched, keys: caseKeys(matched) };
    }
    return scalar;
  };
  return holds(condition, value, read);
}

/**
 * Whether `value` is empty: `null`, no value, an empty string, a `Table`
 * without rows, an array or typed array without items, or a `Row` without
 * cells. A `Row` with one cell and a `Table` with one column and one row are
 * empty when their cell is. Throws {@link ExprCaseValueError} for other
 * objects.
 */
export function caseValueIsEmpty(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  switch (typeof value) {
    case 'string':
      return value === '';
    case 'number':
    case 'bigint':
    case 'boolean':
      return false;
  }
  if (value instanceof Scalar) {
    return caseValueIsEmpty(value.value);
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  if (isTypedArray(value)) {
    return value.length === 0;
  }
  if (value instanceof Table) {
    if (value.numCols === 1 && value.numRows === 1) {
      return caseValueIsEmpty(value.getChildAt(0).raw(0));
    }
    return value.numRows === 0;
  }
  if (value instanceof Row) {
    if (value.length === 1) {
      return caseValueIsEmpty(value.tryGet(value.names[0]));
    }
    return value.length === 0;
  }
  throw new ExprCaseValueError(
    `\`empty\` expected a scalar, an array, a row, or a table, got ${describe(value)}.`,
  );
}

/** Whether `condition` holds for `value`, whose matched value `read` returns. */
function holds(
  condition: ExprCaseCondition,
  value: unknown,
  read: () => { value: CaseValue; keys: readonly string[] },
): boolean {
  if ('equals' in condition) {
    return read().keys.includes(String(condition.equals));
  }
  if ('in' in condition) {
    const { keys } = read();
    return condition.in.some((option) => keys.includes(String(option)));
  }
  if ('null' in condition) {
    return read().value === null;
  }
  if ('empty' in condition) {
    return caseValueIsEmpty(value);
  }
  if ('not' in condition) {
    return !holds(condition.not, value, read);
  }
  if ('all' in condition) {
    return condition.all.every((part) => holds(part, value, read));
  }
  return condition.any.some((part) => holds(part, value, read));
}

/** Whether `value` is a typed array, as `@expr/get` reads a numeric column. */
function isTypedArray(value: unknown): value is ArrayLike<number | bigint> {
  return ArrayBuffer.isView(value) && !(value instanceof DataView);
}
