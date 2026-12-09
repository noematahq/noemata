import { Table as ArrowTable } from '@uwdata/flechette';
import type {
  InMemoryExpression,
  InMemoryScalar,
  InMemoryTableOperation,
} from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { inMemoryColumnField } from './in_memory_arrow_type.ts';
import { inMemoryColumnWriter } from './in_memory_column_writer.ts';
import {
  createInMemoryAggregateAccumulator,
  type InMemoryAggregateState,
} from './in_memory_aggregate_accumulator.ts';
import { InMemoryKeyTrie } from './in_memory_key_trie.ts';
import { inMemoryValueKey } from './in_memory_value_key.ts';
import { CarriedColumnMeta } from './in_memory_column_meta.ts';
import {
  type InMemoryPlanProgram,
  type PreparedInMemoryExpression,
} from './in_memory_plan_program.ts';

function observable(expression: PreparedInMemoryExpression | null): boolean {
  return expression !== null && expression.requiresEvaluation();
}

/** Group discovery and required expression evaluation continue independently of completed kernels. */
export function executeInMemoryAggregate(
  table: Table,
  operation: InMemoryAggregateOperation,
  program: InMemoryPlanProgram,
): Table {
  return program.scope(table, (prepare) => aggregateTable(table, operation, prepare, program));
}

type InMemoryAggregateOperation = Extract<
  InMemoryTableOperation<number>,
  { aggregate: unknown }
>['aggregate'];

function aggregateTable(
  table: Table,
  operation: InMemoryAggregateOperation,
  prepare: (expression: InMemoryExpression<number>) => PreparedInMemoryExpression,
  program: InMemoryPlanProgram,
): Table {
  const keys = operation.keys.map(({ expression }) => prepare(expression));
  const beforeFilter = operation.argument_evaluation === 'before_filter';
  const aggregates = operation.aggregates.map((aggregate) => {
    const kernel = createInMemoryAggregateAccumulator(aggregate, operation.signed_zeros);
    const argument = kernel.expression === null ? null : prepare(kernel.expression);
    const filter = aggregate.filter === undefined ? null : prepare(aggregate.filter);
    // A throwing constant stays lazy, including on empty input and behind a rejecting predicate.
    const matches =
      filter === null
        ? true
        : table.numRows > 0 && !filter.rowDependent && !observable(filter)
          ? filter.read(0) === true
          : null;
    const step =
      kernel.complete === null &&
      matches === true &&
      (kernel.repeat === null || argument === null || argument.rowDependent)
        ? (state: InMemoryAggregateState, row: number) =>
            kernel.update(state, argument?.read(row) ?? null)
        : null;
    return { kernel, argument, filter, matches, step, settled: false };
  });
  // Groups are numbered in first-appearance order. The aggregate states of
  // group `g` are `states[g * width]` to `states[g * width + width - 1]`, and
  // its key values are `groupKeys[g * keys.length]` onwards.
  const width = aggregates.length;
  let groups = 0;
  const states: InMemoryAggregateState[] = [];
  const groupKeys: InMemoryScalar[] = [];
  const newGroup = (): number => {
    for (let index = 0; index < width; index += 1) {
      states.push(aggregates[index]!.kernel.initial);
    }
    groups += 1;
    return groups - 1;
  };
  const global = keys.length === 0 ? newGroup() : null;
  const getGroup =
    keys.length === 0 || table.numRows === 0
      ? null
      : groupLookup(keys, operation.signed_zeros, newGroup, groupKeys);
  for (const [index, aggregate] of aggregates.entries()) {
    const { kernel, argument, matches } = aggregate;
    if (matches === false && (!beforeFilter || !observable(argument))) {
      aggregate.settled = true;
    } else if (
      global !== null &&
      table.numRows > 0 &&
      matches === true &&
      kernel.repeat !== null &&
      (argument === null || (!argument.rowDependent && !observable(argument)))
    ) {
      states[global * width + index] = kernel.repeat(
        states[global * width + index]!,
        argument?.read(0) ?? null,
        table.numRows,
      );
      aggregate.settled = true;
    }
  }
  let pending = aggregates.filter(({ settled }) => !settled).length;
  for (let row = 0; row < table.numRows && (global === null || pending > 0); row += 1) {
    const group = global ?? getGroup!(row);
    for (let index = 0; index < aggregates.length; index += 1) {
      const aggregate = aggregates[index]!;
      if (aggregate.settled) {
        continue;
      }
      if (aggregate.step !== null) {
        states[group * width + index] = aggregate.step(states[group * width + index]!, row);
        continue;
      }
      const { kernel, argument, filter, matches } = aggregate;
      const state = states[group * width + index]!;
      const complete = kernel.complete?.(state) ?? false;
      const evaluatedBefore = beforeFilter && observable(argument);
      const beforeValue = evaluatedBefore ? argument!.read(row) : null;
      const needsPredicate =
        !complete || observable(filter) || (!beforeFilter && observable(argument));
      const accepted = needsPredicate && (matches ?? filter!.read(row) === true);
      if (accepted) {
        const value = evaluatedBefore
          ? beforeValue
          : !complete || observable(argument)
            ? (argument?.read(row) ?? null)
            : null;
        if (!complete) {
          states[group * width + index] = kernel.update(state, value);
        }
      }
      if (global !== null && !observable(argument) && !observable(filter)) {
        const constantFilter = filter === null || !filter.rowDependent;
        if (constantFilter && !accepted) {
          aggregate.settled = true;
        } else if (kernel.complete?.(states[group * width + index]!)) {
          aggregate.settled = true;
        } else if (
          constantFilter &&
          kernel.repeat !== null &&
          (argument === null || !argument.rowDependent)
        ) {
          states[group * width + index] = kernel.repeat(
            states[group * width + index]!,
            argument?.read(row) ?? null,
            table.numRows - row - 1,
          );
          aggregate.settled = true;
        }
        if (aggregate.settled) {
          pending -= 1;
        }
      }
    }
  }
  const outputs = [...operation.keys, ...operation.aggregates];
  // Preserve metadata for keys that directly reference input columns.
  const carried = new CarriedColumnMeta();
  const names = table.names;
  for (const { output, expression } of operation.keys) {
    if ('column' in expression) {
      carried.carry(table, names[expression.column.ref]!, output);
    }
  }
  return Table.fromArrow(
    new ArrowTable(
      {
        fields: program.outputFields(operation, null, () => outputs.map(inMemoryColumnField)),
        metadata: new Map(),
      },
      outputs.map(({ type }, index) => {
        const writer = inMemoryColumnWriter(type, groups);
        if (index < keys.length) {
          for (let group = 0; group < groups; group += 1) {
            writer.add(groupKeys[group * keys.length + index]!);
          }
        } else {
          const aggregate = index - keys.length;
          const { kernel } = aggregates[aggregate]!;
          for (let group = 0; group < groups; group += 1) {
            writer.add(kernel.finish(states[group * width + aggregate]!));
          }
        }
        return writer.finish();
      }),
    ),
    undefined,
    carried.meta,
  );
}

/**
 * Returns a function that finds the group number of a row's key values,
 * calling `newGroup` and appending the key values to `groupKeys` when the row
 * starts a group.
 */
function groupLookup(
  keys: readonly PreparedInMemoryExpression[],
  signedZeros: 'equal' | 'distinct',
  newGroup: () => number,
  groupKeys: InMemoryScalar[],
): (row: number) => number {
  const index = new InMemoryKeyTrie(keys.length);
  /** The key values of the current row. */
  const values = new Array<InMemoryScalar>(keys.length);
  /** The {@link inMemoryValueKey} of each key value of the current row. */
  const cells = new Array<unknown>(keys.length);
  const last = keys.length - 1;
  return (row) => {
    for (let key = 0; key < keys.length; key += 1) {
      const value = keys[key]!.read(row);
      values[key] = value;
      cells[key] = inMemoryValueKey(value, signedZeros);
    }
    const leaf = index.leaf(cells, true);
    let group = leaf.get(cells[last]);
    if (group === undefined) {
      group = newGroup();
      leaf.set(cells[last], group);
      for (let key = 0; key < keys.length; key += 1) {
        groupKeys.push(values[key]!);
      }
    }
    return group;
  };
}
