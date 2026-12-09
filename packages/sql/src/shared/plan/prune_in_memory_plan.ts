import {
  bindExpression,
  bindOperation,
  operationOutputNames,
  visitOperationReads,
} from './bind_in_memory_plan.ts';
import type { InMemoryTableColumns } from './in_memory_table_columns.ts';
import type {
  InMemoryExternalColumns,
  InMemoryQueryPlan,
  InMemoryQuerySource,
  InMemoryTableOperation,
} from './query_plan.ts';

/**
 * The executor's plan of the typed `plan`, built in one pass: source and
 * intermediate columns that the plan does not read are removed, and each
 * column reference is bound to its position in the operation's input table.
 * Each external table becomes an `external_columns` source that reads the
 * input columns the plan reads, in an order the plan fixes, so every position
 * downstream depends only on the plan; a projection that a select applies
 * first to an external table becomes that source's columns. The inputs are
 * read only through `inputs`.
 *
 * Returns `null` when an operation of the plan or of a nested plan appends a
 * column under a name its input table already has: the planner names the
 * columns it computes by position, without reading the inputs, so a source
 * column can hold such a name.
 */
export function pruneInMemoryPlan(
  plan: InMemoryQueryPlan,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): InMemoryQueryPlan<number> | null {
  return prunePlan(plan, null, inputs)?.bound ?? null;
}

/** A bound plan or source, with the names of its output columns in order. */
interface Bound<T> {
  readonly bound: T;
  readonly names: readonly string[];
}

/** `required` names the output columns the consumer reads; `null` keeps every output. */
function prunePlan(
  plan: InMemoryQueryPlan,
  required: ReadonlySet<string> | null,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): Bound<InMemoryQueryPlan<number>> | null {
  if (appendsInputName(plan, inputs)) {
    return null;
  }
  let live = required;
  const operations = [...plan.operations];
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation =
      live === null ? operations[index]! : narrowProjection(operations[index]!, live);
    operations[index] = operation;
    live = liveInput(operation, live);
  }
  const { source } = plan;
  const first = operations[0];
  if ('external_table' in source && first !== undefined && 'project' in first) {
    const { name } = source.external_table;
    return boundPlan(externalColumns(name, first.project.columns, true, inputs), operations, 1);
  }
  const pruned = pruneSource(source, live, inputs);
  if (pruned === null) {
    return null;
  }
  if ('external_columns' in pruned.bound || live === null || !copiesInputColumns(operations)) {
    return boundPlan(pruned, operations, 0);
  }
  // A join keeps every column of both sides, and a subquery's aggregate every key and
  // aggregate; an operation that copies its input would copy them.
  const columns = pruned.names;
  const kept = columns.filter((name) => live.has(name));
  if (kept.length === columns.length) {
    return boundPlan(pruned, operations, 0);
  }
  const projection: InMemoryTableOperation = {
    project: {
      columns: atLeastOne(kept, columns).map((name) => ({
        source: name,
        output: name,
      })),
    },
  };
  return boundPlan(pruned, [projection, ...operations], 0);
}

/** The plan that reads `source` and applies `operations` from `start`, each bound to its input's positions. */
function boundPlan(
  source: Bound<InMemoryQuerySource<number>>,
  operations: readonly InMemoryTableOperation[],
  start: number,
): Bound<InMemoryQueryPlan<number>> {
  let names = source.names;
  const bound: InMemoryTableOperation<number>[] = new Array(operations.length - start);
  for (let index = start; index < operations.length; index++) {
    const operation = operations[index]!;
    const input = names;
    names = operationOutputNames(operation, input);
    bound[index - start] = bindOperation(operation, (name) => input.indexOf(name));
  }
  return { bound: { source: source.bound, operations: bound }, names };
}

/**
 * Returns whether an operation copies every input column before any projection or aggregation.
 */
function copiesInputColumns(operations: readonly InMemoryTableOperation[]): boolean {
  for (const operation of operations) {
    if ('project' in operation || 'aggregate' in operation) {
      return false;
    }
    if (
      'filter' in operation ||
      'sort' in operation ||
      'slice' in operation ||
      'array_join' in operation
    ) {
      return true;
    }
  }
  return false;
}

/** `source` narrowed to the `required` columns and bound; `null` keeps every column. */
function pruneSource(
  source: InMemoryQuerySource,
  required: ReadonlySet<string> | null,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): Bound<InMemoryQuerySource<number>> | null {
  if ('external_table' in source) {
    const { name } = source.external_table;
    const input = inputColumns(inputs, name);
    const names =
      required === null ? [...input.names()] : required.size > 0 ? [...required] : rowColumn(input);
    return externalColumns(
      name,
      names.map((column) => ({ source: column, output: column })),
      false,
      inputs,
    );
  }
  if ('external_columns' in source) {
    const { name, columns, projects } = source.external_columns;
    return externalColumns(name, columns, projects, inputs);
  }
  if ('subquery' in source) {
    const plan = prunePlan(source.subquery.plan, required, inputs);
    return plan === null
      ? null
      : { bound: { subquery: { ...source.subquery, plan: plan.bound } }, names: plan.names };
  }
  if ('union_all' in source) {
    // The union reads its arms by position, so every arm keeps every column.
    const { arms, columns } = source.union_all;
    const bound: InMemoryQueryPlan<number>[] = [];
    for (const arm of arms) {
      const plan = prunePlan(arm, null, inputs);
      if (plan === null) {
        return null;
      }
      bound.push(plan.bound);
    }
    return {
      bound: { union_all: { arms: bound, columns } },
      names: columns.map(({ output }) => output),
    };
  }
  // Join outputs retain every column from each input.
  const left = pruneSource(source.join.left, null, inputs);
  if (left === null) {
    return null;
  }
  const right = pruneSource(source.join.right, null, inputs);
  if (right === null) {
    return null;
  }
  const { join } = source;
  const names = join.columns.map(({ ref }) => ref);
  return {
    bound: {
      join: {
        ...join,
        left: left.bound,
        right: right.bound,
        keys: join.keys.map(({ left: leftName, right: rightName, nulls_equal }) => ({
          nulls_equal,
          left: left.names.indexOf(leftName),
          right: right.names.indexOf(rightName),
        })),
        predicate:
          join.predicate === null
            ? null
            : bindExpression(join.predicate, (name) => names.indexOf(name)),
      },
    },
    names,
  };
}

/** The `external_columns` source that reads `columns` of the input `name`, bound to the input's positions. */
function externalColumns(
  name: string,
  columns: InMemoryExternalColumns['columns'],
  projects: boolean,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): Bound<InMemoryQuerySource<number>> {
  const external: InMemoryExternalColumns<number> = {
    name,
    columns,
    projects,
    positions: new Int32Array(columns.length),
  };
  inputColumns(inputs, name).bind(external);
  return { bound: { external_columns: external }, names: columns.map(({ output }) => output) };
}

/** A table without columns has no rows, so a source that reads nothing reads one column. */
function rowColumn(input: InMemoryTableColumns): string[] {
  const name = input.anyColumn();
  return name === undefined ? [] : [name];
}

function inputColumns(
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
  name: string,
): InMemoryTableColumns {
  const input = inputs.get(name);
  if (input === undefined) {
    throw new Error(`The typed in-memory plan reads the missing input "${name}"`);
  }
  return input;
}

/** Whether an operation of `plan` appends a column under a name its input table has. */
function appendsInputName(
  plan: InMemoryQueryPlan,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): boolean {
  const { operations } = plan;
  for (let index = 0; index < operations.length; index++) {
    for (const output of appendedNames(operations[index]!)) {
      if (hasColumnBefore(plan, index, output, inputs)) {
        return true;
      }
    }
  }
  return false;
}

/** Whether the input table of the operation at `index` of `plan` has a column `name`. */
function hasColumnBefore(
  plan: InMemoryQueryPlan,
  index: number,
  name: string,
  inputs: ReadonlyMap<string, InMemoryTableColumns>,
): boolean {
  for (let position = index - 1; position >= 0; position--) {
    const operation = plan.operations[position]!;
    if ('project' in operation) {
      return operation.project.columns.some(({ output }) => output === name);
    }
    if ('aggregate' in operation) {
      const { keys, aggregates } = operation.aggregate;
      return (
        keys.some(({ output }) => output === name) ||
        aggregates.some(({ output }) => output === name)
      );
    }
    if (appendedNames(operation).includes(name)) {
      return true;
    }
  }
  const { source } = plan;
  if ('external_table' in source) {
    return inputColumns(inputs, source.external_table.name).has(name);
  }
  if ('external_columns' in source) {
    return source.external_columns.columns.some(({ output }) => output === name);
  }
  if ('subquery' in source) {
    const inner = source.subquery.plan;
    return hasColumnBefore(inner, inner.operations.length, name, inputs);
  }
  if ('union_all' in source) {
    return source.union_all.columns.some(({ output }) => output === name);
  }
  return source.join.columns.some(({ ref }) => ref === name);
}

const NOTHING_APPENDED: readonly string[] = [];

/** The names of the columns `operation` appends to its input table. */
function appendedNames(operation: InMemoryTableOperation): readonly string[] {
  if ('compute' in operation) {
    return operation.compute.columns.map(({ output }) => output);
  }
  if ('window' in operation) {
    return operation.window.columns.map(({ output }) => output);
  }
  if ('array_join' in operation) {
    return [operation.array_join.output];
  }
  return 'changes' in operation ? operation.changes.outputs : NOTHING_APPENDED;
}

/**
 * The input columns an operation reads, and those it passes through to a
 * live output; `null` when `live` is `null` and the operation passes every
 * input column through.
 */
function liveInput(
  operation: InMemoryTableOperation,
  live: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  const read = new Set<string>();
  visitOperationReads(operation, (name) => {
    read.add(name);
  });
  if ('project' in operation || 'aggregate' in operation) {
    return read;
  }
  if (live === null) {
    return null;
  }
  const appended = appendedNames(operation);
  for (const name of live) {
    if (!appended.includes(name)) {
      read.add(name);
    }
  }
  return read;
}

function narrowProjection(
  operation: InMemoryTableOperation,
  live: ReadonlySet<string>,
): InMemoryTableOperation {
  if (!('project' in operation)) {
    return operation;
  }
  const { columns } = operation.project;
  const kept = columns.filter(({ output }) => live.has(output));
  if (kept.length === columns.length) {
    return operation;
  }
  return { project: { columns: atLeastOne(kept, columns) } };
}

/** A table without columns has no rows, so a projection that reads nothing keeps the first column. */
function atLeastOne<T>(kept: readonly T[], all: readonly T[]): readonly T[] {
  return kept.length > 0 ? kept : all.slice(0, 1);
}
