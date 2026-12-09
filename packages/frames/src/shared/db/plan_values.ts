import type { StatementHole } from '@noemata/sql/composed_statement.ts';
import type { QueryPlan } from './query_plan.ts';
import { UnboundPlaceholderError } from './plan_values_errors.ts';

/** The name of `hole`, or `undefined` for a value that the tree holds. */
function holeName(hole: StatementHole): string | undefined {
  return 'lookup' in hole ? hole.lookup.name : 'text' in hole ? hole.text.name : undefined;
}

/**
 * The value vector of `plan` with the value of `values` for each named hole
 * whose name `values` holds: what a caller that holds values by name
 * executes the plan with (`QueryExecuteOptions.values`).
 */
export function planValues(
  plan: Pick<QueryPlan, 'holes' | 'values'>,
  values: Readonly<Record<string, unknown>>,
): unknown[] {
  const vector = [...plan.values];
  const { holes } = plan;
  for (let position = 0; position < holes.length; position++) {
    const name = holeName(holes[position]!);
    if (name !== undefined && Object.hasOwn(values, name)) {
      vector[position] = values[name];
    }
  }
  return vector;
}

/** The value of each named hole of `holes` in the value vector `values`, by name, for a reader of the authored names. */
export function holeValuesByName(
  holes: readonly StatementHole[],
  values: readonly unknown[],
): Record<string, unknown> {
  const named: Record<string, unknown> = {};
  for (let position = 0; position < holes.length; position++) {
    const name = holeName(holes[position]!);
    if (name !== undefined && values[position] !== undefined) {
      named[name] = values[position];
    }
  }
  return named;
}

/** Throws `UnboundPlaceholderError` for the first `lookup` hole of `holes` without a value in `values`. */
export function requireLookupValues(
  holes: readonly StatementHole[],
  values: readonly unknown[],
): void {
  for (let position = 0; position < holes.length; position++) {
    const hole = holes[position]!;
    if ('lookup' in hole && values[position] === undefined) {
      throw new UnboundPlaceholderError(hole.lookup.name);
    }
  }
}
