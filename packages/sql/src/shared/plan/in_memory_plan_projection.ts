import type { InMemoryExternalColumns, InMemoryQueryPlan } from './query_plan.ts';

/** Column selections that require no row evaluation, in execution order. */
export interface InMemoryPlanProjection {
  /** The input's columns, which the steps then project. */
  readonly source: InMemoryExternalColumns<number>;
  readonly steps: readonly { readonly columns: readonly { source: number; output: string }[] }[];
}

/**
 * Describe a specialised plan that only selects columns of one input,
 * through nested subqueries too; `null` for any other plan.
 */
export function describeInMemoryPlanProjection(
  plan: InMemoryQueryPlan<number>,
): InMemoryPlanProjection | null {
  const steps: InMemoryPlanProjection['steps'][number][] = [];
  function visit(current: InMemoryQueryPlan<number>): InMemoryExternalColumns<number> | null {
    const { source, operations } = current;
    const input =
      'external_columns' in source
        ? source.external_columns
        : 'subquery' in source
          ? visit(source.subquery.plan)
          : null;
    if (input === null) {
      return null;
    }
    for (const operation of operations) {
      if (!('project' in operation)) {
        return null;
      }
      steps.push(operation.project);
    }
    return input;
  }
  const source = visit(plan);
  return source === null ? null : { source, steps };
}
