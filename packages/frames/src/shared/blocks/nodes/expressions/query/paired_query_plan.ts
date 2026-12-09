import type { QueryValueExpressionText, QuerySelectItem } from '@noemata/sql/structured_query.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import type { ExprQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import type { ExprTimeseriesQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/timeseries_query_schema.ts';
import {
  BACKGROUND_SUFFIX,
  type ExprPairedQueryInput,
  type PairedQueryBackground,
  type PairedQuerySelect,
  type PairedQuerySelectItem,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import { shiftsByComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import {
  PairedQueryBackgroundAliasError,
  PairedQueryColumnCollisionError,
  PairedQueryDuplicateAliasError,
  PairedQueryTransformCompositionError,
} from './query_errors.ts';

/**
 * Internal alias a same-window background rides under inside the SQL. It never
 * reaches the emitted table — the join packs it into its metric's struct — but
 * it is a real output name, which is why the schema reserves the suffix.
 */
export function backgroundAlias(alias: string): string {
  return `${alias}${BACKGROUND_SUFFIX}`;
}

/** A `select` as a list, whichever of its shapes was authored. */
function selectEntries(select: PairedQuerySelect): PairedQuerySelectItem[] {
  return Array.isArray(select) ? select : [select];
}

/**
 * The output names a `select` declares, in order — what a background pairs
 * against and what a consumer reads the pair back by. A bare entry names
 * itself; a map entry names its keys.
 */
export function pairedQueryAliases(select: PairedQuerySelect): string[] {
  return selectEntries(select).flatMap((item) =>
    typeof item === 'string' ? [item] : Object.keys(item),
  );
}

/** The SELECT items a `select` compiles to. */
function selectItems(select: PairedQuerySelect): QuerySelectItem[] {
  return selectEntries(select).flatMap((item) =>
    typeof item === 'string'
      ? [item]
      : Object.entries(item).map(([alias, expression]) => selectItem(alias, expression)),
  );
}

/**
 * One SELECT item for an `alias -> expression` entry.
 *
 * An alias that repeats its own expression (`{ "Cost": "Cost" }` — how you name
 * a view scalar in a slot that demands output names) emits the bare reference
 * rather than `Cost AS Cost`: re-aliasing a view scalar binds the name twice at
 * one level, which the compiler rejects outright. The two spell the same output
 * column, so the reference form is always the safe one.
 */
function selectItem(alias: string, expression: QueryValueExpressionText): QuerySelectItem {
  return alias === expression ? alias : aliasedSelectItem(alias, expression);
}

/**
 * One sub-query of a paired query, identified by the two axes that force a
 * separate `DBQueryContext`:
 *
 * - `shifted` — runs over the background's window, so its columns are the
 *   background of the same-named foreground column.
 * - `grain` — `'rows'` produces the emitted rows (bucketed, or the single
 *   whole-window row when `resolution` is `'none'`); `'window'` is the extra
 *   unbucketed pass that fills {@link WINDOW}.
 *
 * Neither can share a query with its twin, because `_time_grain` and the
 * window macros bind **once per compiled level** — one SQL query cannot be
 * honest about two windows or two grains. One *expression* runs up to four.
 */
export interface PairedQueryStep {
  shifted: boolean;
  grain: 'rows' | 'window';
  query: ExprQuery | ExprTimeseriesQuery;
}

/**
 * The sub-queries a paired query runs, in a stable order.
 *
 * A `select` background shares the foreground's window, so it rides along
 * in the same SELECT as an extra column — one query. A `timerange`
 * background is a different window and therefore a second query. `window`
 * adds an unbucketed pass per window, because the whole-window reading is
 * never a rollup of the buckets. A `previous_period` background is dropped
 * when `hasComparison` is false, because the timerange has no comparison
 * offset to shift by.
 */
export function planPairedQuery(
  input: ExprPairedQueryInput,
  background: PairedQueryBackground | false | undefined,
  hasComparison: boolean,
): PairedQueryStep[] {
  const selectBackground = background && 'select' in background ? background.select : undefined;
  const timerangeBackground =
    background && 'timerange' in background ? background.timerange : undefined;
  const shiftBackground =
    !hasComparison && shiftsByComparison(timerangeBackground?.transform)
      ? undefined
      : timerangeBackground;

  const declared = pairedQueryAliases(input.select);
  const seen = new Set<string>();
  for (const alias of declared) {
    if (alias.endsWith(BACKGROUND_SUFFIX)) {
      throw new PairedQueryColumnCollisionError(alias);
    }
    if (seen.has(alias)) {
      throw new PairedQueryDuplicateAliasError(alias);
    }
    seen.add(alias);
  }

  if (selectBackground) {
    const unknown = Object.keys(selectBackground).filter((alias) => !seen.has(alias));
    if (unknown.length > 0) {
      throw new PairedQueryBackgroundAliasError(unknown, declared);
    }
  }

  if (input.timerange?.transform !== undefined && shiftBackground !== undefined) {
    throw new PairedQueryTransformCompositionError();
  }

  const select: QuerySelectItem[] = selectItems(input.select);
  for (const [alias, expression] of Object.entries(selectBackground ?? {})) {
    select.push(selectItem(backgroundAlias(alias), expression));
  }

  const body = {
    from: input.from,
    select,
    ...(input.where !== undefined ? { where: input.where } : {}),
  };

  const step = (
    transform: ExprPairedQueryInput['timerange'],
    shifted: boolean,
    grain: PairedQueryStep['grain'],
  ): PairedQueryStep => {
    const options = {
      ...(transform?.transform !== undefined
        ? { timerange: { transform: transform.transform } }
        : {}),
    };
    // Only the row grain buckets; the window grain is unbucketed by definition.
    const resolution =
      grain === 'rows' && input.resolution !== 'none' ? input.resolution : undefined;
    return {
      shifted,
      grain,
      query:
        resolution !== undefined
          ? { '@expr/timeseries_query': { ...body, resolution, ...options } }
          : { '@expr/query': { ...body, ...options } },
    };
  };

  // A bucketed query always also runs the unbucketed window pass: the metric's
  // whole-window reading is folded into its column beside the buckets, and it
  // is never a rollup of them. With `resolution: 'none'` the emitted rows
  // already are the window, so there is nothing extra to run.
  const bucketed = input.resolution !== 'none';
  const windows: [ExprPairedQueryInput['timerange'], boolean][] = [[input.timerange, false]];
  if (shiftBackground !== undefined) {
    windows.push([shiftBackground, true]);
  }

  const steps = windows.map(([transform, shifted]) => step(transform, shifted, 'rows'));
  if (bucketed) {
    steps.push(...windows.map(([transform, shifted]) => step(transform, shifted, 'window')));
  }
  return steps;
}
