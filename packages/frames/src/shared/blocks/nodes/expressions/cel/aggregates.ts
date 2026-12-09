import type { Aggregator } from '@noemata/table/ops/aggregator.ts';
import { mean } from '@noemata/table/ops/aggregators.ts';

/**
 * CEL aggregate registry — the single seam mapping an aggregate
 * function name (as written in a CEL expression, e.g. `mean(cost)`) to
 * the {@link Aggregator} that folds a column to a scalar.
 *
 * This is the reduction primitive's entry point (see
 * `packages/dev-docs/content/frames/cel-compute-architecture.md` §8): an aggregate is a
 * `set → scalar` fold whose result is broadcast back across every row.
 * Aggregators are reused verbatim from `values/ops/aggregators.ts` — the
 * fold, the static output type, and SQL-aligned null-skip all come for
 * free.
 *
 * Step 1 ships `mean` only. `sum`/`count`/`min`/`max` are one-line
 * additions here (their aggregators already exist), and `.over(keys)`
 * partitioning, sketches, and the rest of the §8 foundation build on
 * this same registry.
 */
const CEL_AGGREGATES: Readonly<Record<string, Aggregator>> = Object.freeze({
  mean,
});

/** True iff `name` is a registered CEL aggregate function. */
export function isCELAggregate(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(CEL_AGGREGATES, name);
}

/** Resolve the {@link Aggregator} for an aggregate name, or `undefined`. */
export function resolveAggregator(name: string): Aggregator | undefined {
  return CEL_AGGREGATES[name];
}
