import { READS_COLUMN, type PlanCode } from './plan_code.ts';
import { visitOperationReads } from './bind_in_memory_plan.ts';
import type {
  InMemoryQueryPlan,
  InMemoryQuerySource,
  InMemoryRowCount,
  InMemoryTableOperation,
} from './query_plan.ts';
import {
  untypedSelect,
  type UntypedQuery,
  type UntypedSlice,
  type UntypedSource,
  type UntypedStatementPlan,
} from './untyped_plan.ts';

/** Routing facts for one source occurrence; a repeated join input contributes once per side. */
export interface InMemoryPlanWork {
  readonly name: string;
  readonly touches_rows: boolean;
  readonly slices: readonly { offset: number; limit: number | null }[];
  /** Source positions read before replacement, or `null` when every input column is carried. */
  readonly columns: readonly number[] | null;
}

/** Compute input and cell-count facts once, without retaining executable expression objects. */
export function describeInMemoryPlanWork(
  plan: InMemoryQueryPlan<number>,
): readonly InMemoryPlanWork[] {
  const result: InMemoryPlanWork[] = [];
  const visit = (
    source: InMemoryQuerySource<number>,
    operations: readonly InMemoryTableOperation<number>[],
    joined: boolean,
  ): void => {
    if ('subquery' in source) {
      const inner = source.subquery.plan;
      visit(inner.source, [...inner.operations, ...operations], joined);
    } else if ('join' in source) {
      visit(source.join.left, [], true);
      visit(source.join.right, [], true);
    } else if ('union_all' in source) {
      // Like a join's sides, each arm's rows reach the operations above only combined.
      for (const arm of source.union_all.arms) {
        visit(arm.source, arm.operations, true);
      }
    } else {
      const slices: { offset: number; limit: number | null }[] = [];
      let touched = joined;
      for (const operation of operations) {
        if ('slice' in operation) {
          const { offset, limit } = operation.slice;
          slices.push(estimatedSlice(offset, limit));
          touched = true;
        } else if (!('project' in operation)) {
          touched = true;
          break;
        }
      }
      const positions = new Set<number>();
      let columns: readonly number[] | null = null;
      for (const operation of operations) {
        visitOperationReads(operation, (position) => {
          positions.add(position);
        });
        if ('project' in operation || 'aggregate' in operation) {
          columns = [...positions];
          break;
        }
      }
      if ('external_table' in source) {
        result.push({ name: source.external_table.name, touches_rows: touched, slices, columns });
        return;
      }
      // The operations read the source's columns, which read the input positions it holds.
      const external = source.external_columns;
      const read = columns ?? external.positions.keys();
      const inputColumns = new Set<number>();
      for (const position of read) {
        inputColumns.add(external.positions[position]!);
      }
      result.push({
        name: external.name,
        touches_rows: touched,
        slices,
        columns: [...inputColumns],
      });
    }
  };
  visit(plan.source, plan.operations, false);
  return result;
}

/**
 * The routing facts of a statement plan, read without the inputs' schemas:
 * every input column counts, and a select touches rows unless it only
 * selects source columns by name or star.
 */
export function describeStatementPlanWork(plan: UntypedStatementPlan): readonly InMemoryPlanWork[] {
  const result: InMemoryPlanWork[] = [];
  const visit = (
    source: UntypedSource,
    slices: { offset: number; limit: number | null }[],
    touched: boolean,
  ): void => {
    if ('subquery' in source) {
      visitQuery(source.subquery.query, slices, touched);
    } else if ('join' in source) {
      visit(source.join.left, [], true);
      visit(source.join.right, [], true);
    } else if ('union_all' in source) {
      for (const arm of source.union_all.arms) {
        visitQuery(arm, [], true);
      }
    } else {
      result.push({
        name: source.external_table.name,
        touches_rows: touched,
        slices,
        columns: null,
      });
    }
  };
  const visitQuery = (
    query: UntypedQuery,
    outer: { offset: number; limit: number | null }[],
    touched: boolean,
  ): void => {
    const select = untypedSelect(query);
    const slices = select.slice === null ? outer : [sliceOf(select.slice), ...outer];
    visit(select.source, slices, touched || slices.length > 0 || touchesRows(query, plan.code));
  };
  visitQuery(plan.query, [], false);
  return result;
}

/** Whether a select does more than select source columns by name or star. */
function touchesRows(query: UntypedQuery, code: PlanCode): boolean {
  if ('grouped' in query) {
    return true;
  }
  const { where, sorts, items, array_join: arrayJoin } = query.rows;
  return (
    where !== null ||
    arrayJoin !== null ||
    sorts.length > 0 ||
    (items !== null &&
      items.some(
        (item) =>
          !('star' in item) &&
          !('name' in item && code.ops[item.name.expression + 2] === READS_COLUMN),
      ))
  );
}

function sliceOf(slice: UntypedSlice): { offset: number; limit: number | null } {
  return estimatedSlice(slice.offset, slice.limit);
}

/** A count an execution parameter supplies does not narrow the estimate. */
function estimatedSlice(
  offset: InMemoryRowCount,
  limit: InMemoryRowCount | null,
): { offset: number; limit: number | null } {
  return {
    offset: typeof offset === 'number' ? offset : 0,
    limit: typeof limit === 'number' ? limit : null,
  };
}
