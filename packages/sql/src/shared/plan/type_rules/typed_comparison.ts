import { scalarType, scalarValueType } from '../in_memory_type.ts';
import type { InMemoryComparison } from '../in_memory_type_rules.ts';
import type { InMemoryExpression, InMemoryTypedExpression } from '../query_plan.ts';

/** `a AND b` or `a OR b` over boolean or NULL operands. */
export function typedLogical(
  operator: 'and' | 'or',
  a: InMemoryTypedExpression,
  b: InMemoryTypedExpression,
): InMemoryTypedExpression | undefined {
  if (!isBooleanValue(a) || !isBooleanValue(b)) {
    return undefined;
  }
  const operands = { left: a.expression, right: b.expression };
  return boolean(
    operator === 'and' ? { and: operands } : { or: operands },
    a.type.nullable || b.type.nullable,
  );
}

/**
 * The comparison `a <operator> b` over operands of one scalar category, or of
 * two numeric ones; a NULL operand compares with any category.
 */
export function typedComparison(
  operator: InMemoryComparison,
  a: InMemoryTypedExpression,
  b: InMemoryTypedExpression,
  strings: 'utf8' | 'utf16',
): InMemoryTypedExpression | undefined {
  if (
    scalarType(a.type) === 'list' ||
    scalarType(b.type) === 'list' ||
    scalarType(a.type) === 'map' ||
    scalarType(b.type) === 'map' ||
    (scalarType(a.type) !== 'null' &&
      scalarType(b.type) !== 'null' &&
      scalarType(a.type) !== scalarType(b.type) &&
      !(isNumeric(a) && isNumeric(b)))
  ) {
    return undefined;
  }
  if (operator === 'distinct' || operator === 'not_distinct') {
    const expression: InMemoryExpression = {
      compare: { operator: 'not_distinct', left: a.expression, right: b.expression, strings },
    };
    return boolean(operator === 'distinct' ? { not: { expression } } : expression, false);
  }
  return boolean(
    { compare: { operator, left: a.expression, right: b.expression, strings } },
    a.type.nullable || b.type.nullable,
  );
}

/** `NOT value` over a boolean or NULL operand. */
export function typedNot(value: InMemoryTypedExpression): InMemoryTypedExpression | undefined {
  return isBooleanValue(value)
    ? boolean({ not: { expression: value.expression } }, value.type.nullable)
    : undefined;
}

/** `IS NULL`, or `IS NOT NULL` when `negated`, over the operand `value`. */
export function typedIsNull(
  value: InMemoryTypedExpression,
  negated: boolean,
): InMemoryTypedExpression {
  const expression: InMemoryExpression = { is_null: { expression: value.expression } };
  return boolean(negated ? { not: { expression } } : expression, false);
}

/** Whether `value` is a boolean or NULL operand, which a SQL-standard condition accepts as it is. */
export function isBooleanValue(value: InMemoryTypedExpression): boolean {
  return scalarType(value.type) === 'boolean' || scalarType(value.type) === 'null';
}

function isNumeric(value: InMemoryTypedExpression): boolean {
  return scalarType(value.type) === 'number' || scalarType(value.type) === 'bigint';
}

function boolean(expression: InMemoryExpression, nullable: boolean): InMemoryTypedExpression {
  return { expression, type: scalarValueType('boolean', nullable) };
}
