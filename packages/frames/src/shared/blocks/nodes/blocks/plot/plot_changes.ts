import { q } from '@noemata/sql/query_node.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ExpressionStructuredQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/expression_structured_query.ts';
import type {
  ChangesAnnotationName,
  ExprChangesInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import type { PlotAnnotation } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import type {
  PlotChangesInput,
  PlotMarkType,
  PlotScalelessMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';

import { TIME_BUCKET } from '../../../../db/frame_runtime.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';

/**
 * The `@expr/changes` output columns the sugar reads, spelled once so the
 * wrapper query, the annotation channels, and the tests agree on the same
 * names. The `satisfies` clause pins each entry to a real member of the
 * detector's exported {@link CHANGES_ANNOTATION_NAMES}, so a renamed
 * column trips the compiler instead of silently misreading.
 */
const CHANGES_COLUMNS = {
  kind: 'kind',
  severity: 'severity',
} as const satisfies Record<string, ChangesAnnotationName>;

/**
 * The `kind` value the detector emits as a series-level verdict (see
 * `CHANGE_KINDS` in `detect_changes.ts`). It carries no bucket and so
 * doesn't render as an annotation — the wrapper query drops it.
 */
const SERIES_LEVEL_VERDICT_KIND = 'non_stationary';

/**
 * The wrapper query's `where` predicate: keep only rows the detector
 * labelled with a change. Hoisted to module scope so every call to
 * `changesToAnnotation` returns the same AST node identity — downstream
 * caches on the parsed query then survive across renders.
 *
 * `ExpressionStructuredQuery.where` accepts a pre-built
 * `QueryExpressionNode`, so the predicate goes into the slot as itself.
 */
const KIND_COLUMN = q.cached.ident(CHANGES_COLUMNS.kind);
const WHERE_NON_CHANGE_ROWS = q.cached.and([
  q.cached.isNotNull(KIND_COLUMN),
  q.cached.binary(KIND_COLUMN, { not_equal: {} }, q.cached.string(SERIES_LEVEL_VERDICT_KIND)),
]);

/**
 * Sugar for a series mark's `changes: true`: build one annotation reading
 * from an `@expr/query` wrapping `@expr/changes`. Change annotations then
 * flow through the same pipeline as any hand-authored annotation:
 * `color: { severity: 'severity' }` reads the severity column per row
 * through the `annotation_severity` palette; `label: 'kind'` reads the
 * kind into the in-frame caption and the crosshair tooltip. The wrapper
 * query filters out the non-change rows the detector emits (`kind` null,
 * or `non_stationary`).
 *
 * The `@expr/query` wrapper runs against the in-memory `@expr/changes`
 * output — the query pipeline lifts an `@expr/*` in `from:` to an
 * external table — so no traffic goes back to the remote database for a
 * change annotation on a mark that already has its data at hand.
 *
 * An author who wants finer control can write the same annotation by
 * hand; this function is only the shorthand for the common case.
 */
export function changesToAnnotation(mark: PlotScalelessMark): PlotAnnotation | undefined {
  const cached = ANNOTATION_CACHE.get(mark);
  if (cached !== undefined) {
    return cached === NO_ANNOTATION ? undefined : cached;
  }
  const built = buildChangesAnnotation(mark);
  ANNOTATION_CACHE.set(mark, built ?? NO_ANNOTATION);
  return built;
}

/**
 * Preserves annotation identity across renders where the source mark
 * object hasn't changed identity — `normalizePlotInput` already tries
 * hard to keep marks stable, and downstream resolution / query
 * compilation caches key on identity, so a fresh `PlotAnnotation` per
 * render would defeat that even when the sugar's inputs are unchanged.
 */
const ANNOTATION_CACHE = new WeakMap<PlotScalelessMark, PlotAnnotation | typeof NO_ANNOTATION>();
const NO_ANNOTATION = Symbol('no-annotation');

function buildChangesAnnotation(mark: PlotScalelessMark): PlotAnnotation | undefined {
  const { type, value } = fromExternalVariant(mark);
  const markType = type as PlotMarkType;
  if (!supportsChanges(markType)) {
    return undefined;
  }
  const channels = value as Record<string, unknown>;
  const input = channels.changes as PlotChangesInput | undefined;
  if (input === undefined || input === false) {
    return undefined;
  }
  const options = input === true ? {} : input;

  // `data` for `@expr/changes` comes from the mark's own `from`; if the
  // mark reads no data (a constant mark), change detection is a no-op.
  const from = channels.from;
  if (from === undefined) {
    return undefined;
  }
  const value_ = channelString(channels.y);
  const along = channelString(channels.x);
  if (value_ === undefined) {
    return undefined;
  }
  // The series axis for `by`: the mark's series-defining channels
  // (`color` / `z`) plus its facets (`fx` / `fy`). A faceted plot has
  // one series per (color × fx × fy); the detector needs the same
  // grouping so a small-multiples plot doesn't merge rows across
  // facets. A `{ literal }` colour is one series and contributes
  // nothing to `by`.
  const by = [channels.color, channels.z, channels.fx, channels.fy]
    .map((slot) => channelString(slot))
    .filter((v): v is string => v !== undefined);
  // The detector carries its `by` columns through, so a change on a faceted
  // mark binds the same facet channels and lands in its own row instead of
  // repeating across every facet.
  const fx = channelString(channels.fx);
  const fy = channelString(channels.fy);

  const changesExpr: { '@expr/changes': ExprChangesInput } = {
    '@expr/changes': {
      ...options,
      from,
      value: value_,
      ...(along !== undefined && { along }),
      ...(by.length > 0 && { by }),
    } as ExprChangesInput,
  };

  const body: ExpressionStructuredQuery = {
    from: changesExpr,
    where: WHERE_NON_CHANGE_ROWS,
  };
  const wrapped = { '@expr/query': body };

  const xColumn = along ?? TIME_BUCKET;
  return {
    point: {
      from: wrapped,
      x: xColumn,
      ...(fx !== undefined && { fx }),
      ...(fy !== undefined && { fy }),
      color: { severity: CHANGES_COLUMNS.severity },
      // Each change carries its `kind` (`spike` / `step_up` / …) as the
      // in-frame caption at the top of the rule and as the tooltip label,
      // so the strip of markers reads like a legend for the plot below.
      label: CHANGES_COLUMNS.kind,
    },
  };
}

/** Series marks — the ones with `value` on y and `domain` on x. */
function supportsChanges(type: PlotMarkType): boolean {
  const meta = PLOT2_MARK_META[type];
  return meta.value === 'y' && meta.domain === 'x';
}

/** A channel authored as a bare column reference (a string), else undefined. */
function channelString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
