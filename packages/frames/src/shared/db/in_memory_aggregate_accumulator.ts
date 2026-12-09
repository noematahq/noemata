import type {
  InMemoryAggregate,
  InMemoryExpression,
  InMemoryScalar,
} from '@noemata/sql/plan/query_plan.ts';
import { compareUTF8 } from './in_memory_utf8_order.ts';
import { inMemoryValueKey } from './in_memory_value_key.ts';

/** Running state for one aggregate in one group: a scalar or values seen by `count(DISTINCT …)`. */
export type InMemoryAggregateState = InMemoryScalar | Set<ReturnType<typeof inMemoryValueKey>>;

/** Kernel capabilities describe accumulation independently of expression evaluation and grouping. */
export interface InMemoryAggregateAccumulator<S = InMemoryAggregateState> {
  expression: InMemoryExpression<number> | null;
  initial: S;
  update: (state: S, value: InMemoryScalar) => S;
  finish: (state: S) => InMemoryScalar;
  complete: ((state: S) => boolean) | null;
  /** Consume identical arguments without changing sequential arithmetic semantics. */
  repeat: ((state: S, value: InMemoryScalar, rows: number) => S) | null;
}

/** Construct accumulation transitions and cardinality shortcuts for a lowered kernel. */
export function createInMemoryAggregateAccumulator(
  aggregate: InMemoryAggregate<number>,
  signedZeros: 'equal' | 'distinct',
): InMemoryAggregateAccumulator {
  if ('count_distinct' in aggregate) {
    const update = (state: InMemoryAggregateState, value: InMemoryScalar) => {
      if (value === null) {
        return state;
      }
      // Each group starts from the shared `null` and creates its own set.
      const seen = state instanceof Set ? state : new Set<ReturnType<typeof inMemoryValueKey>>();
      seen.add(inMemoryValueKey(value, signedZeros));
      return seen;
    };
    return {
      expression: aggregate.count_distinct.expression,
      initial: null,
      update,
      finish: (state) => BigInt(state instanceof Set ? state.size : 0),
      complete: null,
      repeat: (state, value, rows) => (rows === 0 ? state : update(state, value)),
    };
  }
  // A scalar kernel only receives the states it created, so its narrower state type holds.
  return createInMemoryScalarAccumulator(aggregate) as InMemoryAggregateAccumulator;
}

/** Construct a kernel whose state is a single scalar. */
export function createInMemoryScalarAccumulator(
  aggregate: Exclude<InMemoryAggregate<number>, { count_distinct: unknown }>,
): InMemoryAggregateAccumulator<InMemoryScalar> {
  if ('count' in aggregate) {
    const increment = (state: InMemoryScalar, value: InMemoryScalar, rows: number) =>
      aggregate.count.expression === null || value !== null
        ? BigInt(state as bigint) + BigInt(rows)
        : state;
    return {
      expression: aggregate.count.expression,
      initial: 0n,
      update:
        aggregate.count.expression === null
          ? (state) => (state as bigint) + 1n
          : (state, value) => (value === null ? state : (state as bigint) + 1n),
      finish: (state) => state,
      complete: null,
      repeat: increment,
    };
  }
  if ('sum' in aggregate) {
    const type = aggregate.type.value;
    const wrap = 'integer' in type && type.integer.signed ? BigInt.asIntN : BigInt.asUintN;
    const update =
      'float' in type
        ? (state: InMemoryScalar, value: InMemoryScalar) =>
            value === null ? state : (state === null ? 0 : Number(state)) + Number(value)
        : (state: InMemoryScalar, value: InMemoryScalar) =>
            value === null
              ? state
              : wrap(
                  64,
                  (state === null ? 0n : (state as bigint)) +
                    (typeof value === 'boolean'
                      ? value
                        ? 1n
                        : 0n
                      : BigInt(value as number | bigint)),
                );
    return {
      expression: aggregate.sum.expression,
      initial: null,
      update,
      finish: (state) => state ?? aggregate.sum.empty,
      complete: null,
      repeat:
        'integer' in type
          ? (state, value, rows) =>
              rows === 0 || value === null
                ? state
                : wrap(
                    64,
                    (state === null ? 0n : (state as bigint)) +
                      BigInt(rows) *
                        (typeof value === 'boolean'
                          ? value
                            ? 1n
                            : 0n
                          : BigInt(value as number | bigint)),
                  )
          : null,
    };
  }

  const spec =
    'first' in aggregate ? aggregate.first : 'min' in aggregate ? aggregate.min : aggregate.max;
  const update = (state: InMemoryScalar, value: InMemoryScalar) => {
    if (value === null) {
      return state;
    }
    if (state === null) {
      return value;
    }
    if ('first' in aggregate) {
      return state;
    }
    return ('min' in aggregate ? value < state : greater(value, state, aggregate.max))
      ? value
      : state;
  };
  return {
    expression: spec.expression,
    initial: null,
    update,
    finish: (state) => state ?? spec.empty,
    complete: 'first' in aggregate ? (state) => state !== null : null,
    repeat: (state, value, rows) => (rows === 0 ? state : update(state, value)),
  };

  function greater(
    a: Exclude<InMemoryScalar, null>,
    b: Exclude<InMemoryScalar, null>,
    options: { strings: 'utf8' | 'utf16'; nan: 'ignore' | 'greatest' },
  ): boolean {
    if (typeof a === 'number' && Number.isNaN(a)) {
      return options.nan === 'greatest';
    }
    if (typeof b === 'number' && Number.isNaN(b)) {
      return options.nan === 'ignore';
    }
    return options.strings === 'utf8' && typeof a === 'string' && typeof b === 'string'
      ? compareUTF8(a, b) > 0
      : a > b;
  }
}
