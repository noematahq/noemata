import type { Observable } from 'rxjs';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { optionalContextValue$ } from '../../../runtime/context/optional_context_value.ts';
import type { ReadableContext } from '../../../runtime/context/readable_context.ts';
import {
  TimerangeContext,
  TimerangeEvaluationContext,
  type TimerangeEvaluation,
} from '../../../runtime/timerange_context.ts';
import { TimerangeRoundingContext } from '../../../runtime/timerange_rounding.ts';
import { FilterContext, type Filter } from '../../../runtime/filter_context.ts';
import { constantSource, deferSource } from '../../../runtime/expressions/expression_source.ts';
import type { Stages } from '../../../runtime/expressions/stages.ts';

const NO_FILTERS$ = constantSource<Filter[]>([]);
const FALSE$ = constantSource(false);

/**
 * The timerange, timerange evaluation instant, and rounding setting that a
 * query reads from its context. Queries inside `@block/context` use the
 * values declared by that block's `extend` scope. Each stream is an
 * `ExpressionSource`.
 */
export interface QueryContextStreams {
  readonly timerange$: Observable<Timerange | undefined>;
  /** The instant relative bounds resolve against; see {@link TimerangeEvaluation}. */
  readonly timerangeEvaluation$: Observable<TimerangeEvaluation>;
  /** Whether each query level expands its window to the bucket grid. */
  readonly roundTimerange$: Observable<boolean>;
}

/** Returns the {@link QueryContextStreams} of `ctx`. */
export function queryContextStreams(ctx: ReadableContext): QueryContextStreams {
  return {
    timerange$: optionalContextValue$(TimerangeContext, ctx),
    // Relative bounds use the instant from the current scope. Replacing the
    // evaluation emits; stamping it again does not.
    //
    // Always present: the engine root seeds one, and a window scope shadows it.
    timerangeEvaluation$: deferSource(() => ctx.value$(TimerangeEvaluationContext)),
    // Unseeded outside the interactive host, where a query runs on the window
    // it was given; see `TimerangeRoundingContext`.
    roundTimerange$: deferSource<boolean>(() =>
      ctx.has(TimerangeRoundingContext) ? ctx.value$(TimerangeRoundingContext) : FALSE$,
    ),
  };
}

/**
 * Returns the enabled filters from `ctx`, as a stage of `stages`. Disabled
 * filters remain registered for the filter bar but do not affect queries.
 * Returns an empty list when `ctx` has no `FilterContext`.
 */
export function queryFilters$(ctx: ReadableContext, stages: Stages): Observable<Filter[]> {
  if (!ctx.has(FilterContext)) {
    return NO_FILTERS$;
  }
  const all$ = stages.switchMap(
    [deferSource(() => ctx.value$(FilterContext))],
    (api): Observable<Filter[]> => (api ? api.allFilters$ : NO_FILTERS$),
  );
  return stages.map([all$], (filters) => filters.filter((filter) => !filter.disabled), {
    share: 'replay',
  });
}
