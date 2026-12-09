import { scalarType, type InMemoryValueType } from '../in_memory_type.ts';
import type { InMemoryOperands, InMemoryTypeRules } from '../in_memory_type_rules.ts';
import type { InMemoryTypedExpression } from '../query_plan.ts';
import { commonValueType } from './common_value_type.ts';

/**
 * The CASE expression over `operands` in the `case` operation's layout, with
 * every branch typed before execution. A simple CASE evaluates its operand
 * once, and `nullsEqual` makes a NULL operand match a NULL `when` value.
 */
export function typedCase(
  rules: InMemoryTypeRules,
  operands: InMemoryOperands,
  simple: boolean,
  nullsEqual: boolean,
): InMemoryTypedExpression | undefined {
  const first = simple ? 1 : 0;
  const branchCount = (operands.count - first - 1) / 2;
  if (branchCount < 1) {
    return undefined;
  }
  const operand = simple ? operands.at(0) : null;
  if (operand === undefined || (operand !== null && !comparable(operand.type))) {
    return undefined;
  }
  const branches: PlannedCaseBranch[] = [];
  for (let branch = 0; branch < branchCount; branch++) {
    const when = operands.at(first + 2 * branch);
    const then = operands.at(first + 2 * branch + 1);
    if (when === undefined || then === undefined) {
      return undefined;
    }
    const branchResult = rules.result(then, 'branch');
    if (branchResult === undefined) {
      return undefined;
    }
    if (operand !== null) {
      const a = scalarType(operand.type);
      const b = scalarType(when.type);
      if (
        !comparable(when.type) ||
        (a !== 'null' &&
          b !== 'null' &&
          a !== b &&
          !(['number', 'bigint'].includes(a) && ['number', 'bigint'].includes(b)))
      ) {
        return undefined;
      }
      branches.push({ when, then: branchResult });
    } else {
      const predicate = rules.condition(when, 'branch');
      if (predicate === undefined) {
        return undefined;
      }
      branches.push({ when: predicate, then: branchResult });
    }
  }
  const otherwise = operands.at(operands.count - 1);
  if (otherwise === undefined) {
    return undefined;
  }
  const fallback = rules.result(otherwise, 'branch');
  if (fallback === undefined) {
    return undefined;
  }
  return plannedCase(operand, branches, fallback, operand !== null && nullsEqual);
}

/**
 * Whether a simple CASE operand or `when` value supports value comparison.
 * The executor compares list and map cells by identity.
 */
function comparable(type: InMemoryValueType): boolean {
  const scalar = scalarType(type);
  return scalar !== 'map' && scalar !== 'list';
}

/** A planned branch of a CASE expression: its condition or compared value, and its result. */
export interface PlannedCaseBranch {
  readonly when: InMemoryTypedExpression;
  readonly then: InMemoryTypedExpression;
}

/**
 * The CASE expression over planned parts: the simple CASE operand or `null`,
 * the branches, and the `ELSE` result. Each result is cast to the common
 * result type, and `undefined` is returned when the results have none.
 */
export function plannedCase(
  operand: InMemoryTypedExpression | null,
  branches: readonly PlannedCaseBranch[],
  fallback: InMemoryTypedExpression,
  nullsEqual: boolean,
): InMemoryTypedExpression | undefined {
  const type = commonValueType([...branches.map((branch) => branch.then.type), fallback.type]);
  if (type === undefined) {
    return undefined;
  }
  return {
    type,
    expression: {
      case: {
        operand: operand?.expression ?? null,
        nulls_equal: nullsEqual,
        branches: branches.map((branch) => ({
          when: branch.when.expression,
          then: {
            cast: {
              nulls: 'propagate',
              expression: branch.then.expression,
              source_type: branch.then.type,
              type,
            },
          },
        })),
        otherwise: {
          cast: {
            nulls: 'propagate',
            expression: fallback.expression,
            source_type: fallback.type,
            type,
          },
        },
      },
    },
  };
}
