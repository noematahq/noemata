import { q, type QueryBuilder, type QuerySortItemNode } from '@noemata/sql/query_node.ts';
import { dividesDay, floorToGrid } from '@noemata/std/timerange/time_grid.ts';
import type { Timerange, TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { CHANGES_ANNOTATION_NAMES } from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  parseWorkflowDuration,
  workflowDurationInterval,
} from '@noemata/frames-schema/workflows/workflow_duration.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { detectionGroupNames } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DEFAULT_MIN_SEGMENT_SIZE } from '../../blocks/nodes/expressions/changes/detect_changes.ts';
import { MAX_SERIES_POINTS } from '../../blocks/nodes/expressions/series_input.ts';
import { TIME_BUCKET } from '../../db/frame_runtime.ts';
import type {
  BoundStatement,
  NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { detectionLookbackMs } from './detection_lookback.ts';
import {
  DETECTION_KIND_COLUMN,
  DETECTION_LEVEL_COLUMN,
  validateGroupNames,
} from './detection_columns.ts';
import type { ChangesDetectionNode } from './detection_node.ts';
import { detectionSourceStatementRun } from './detection_source_query.ts';
import type { DetectionSourceRelation } from './detection_source_node.ts';
import { CHANGES_CURSOR_COLUMNS, CHANGES_INTERNAL_COLUMNS } from './changes_cursor.ts';
import type { ChangesStatements } from './changes_query.ts';

/**
 * The finding columns a `changes` detection outputs beside its group
 * dimensions: the bucket the change lands on, and the detector's annotation
 * columns, each under the `change_` prefix so none collides with a dimension
 * or with the machine's `level`/`kind` verdict columns. The names mirror the
 * `change.*` record attributes; the detector's `kind` is `change_type`.
 */
export const CHANGES_COLUMNS = {
  boundary: 'change_boundary',
  type: 'change_type',
  direction: 'change_direction',
  magnitude: 'change_magnitude',
  severity: 'change_severity',
  valueBefore: 'change_value_before',
  valueAfter: 'change_value_after',
} as const;

/** The detector's annotation names under the variant's output names. */
const ANNOTATION_RENAMES: Record<(typeof CHANGES_ANNOTATION_NAMES)[number], string> = {
  kind: CHANGES_COLUMNS.type,
  direction: CHANGES_COLUMNS.direction,
  magnitude: CHANGES_COLUMNS.magnitude,
  severity: CHANGES_COLUMNS.severity,
  provisional: CHANGES_INTERNAL_COLUMNS.provisional,
  value_before: CHANGES_COLUMNS.valueBefore,
  value_after: CHANGES_COLUMNS.valueAfter,
};

/** The bucket grid one occurrence evaluates on. */
export interface ChangesGrid {
  /** Bucket width in milliseconds. */
  intervalMs: number;
  /** The width in the query layer's shape, for the bucket query's `resolution`. */
  interval: TimeInterval;
  /** The lookback in milliseconds, a whole number of buckets. */
  windowMs: number;
  /** Minimum buckets needed to detect a change. */
  minimumBuckets: number;
}

/**
 * The grid from the definition and the occurrence window: `interval`
 * defaults to the occurrence window's width, and `window` is quantized up to
 * whole buckets. Bounded by the detector's series cap, so an oversized
 * lookback fails here with the remedy rather than stalling on segmentation.
 */
export function changesGrid(
  detection: ResolvedDetectionChanges,
  occurrence: Timerange,
): ChangesGrid {
  const intervalMs =
    detection.interval === undefined
      ? occurrence.end - occurrence.start
      : parseWorkflowDuration(detection.interval);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new DetectionConfigError(
      `a changes bucket interval must be positive, got ${intervalMs}.`,
    );
  }
  const interval =
    detection.interval === undefined
      ? intervalFromMs(intervalMs)
      : workflowDurationInterval(detection.interval);
  // Validation checks a schedule's `every`, but not an authored `interval`, a
  // `window` the default interval is taken from, or a calendar cadence whose
  // occurrence width changes across a DST transition.
  if (!dividesDay(interval)) {
    throw new DetectionConfigError(
      `a changes bucket interval of ${interval.value} ${interval.unit} does not divide a day evenly. Use an interval that divides 24 hours, or a whole number of days.`,
    );
  }
  const buckets = Math.ceil(parseWorkflowDuration(detection.window) / intervalMs);
  if (buckets > MAX_SERIES_POINTS) {
    throw new DetectionConfigError(
      `a changes window of ${detection.window} at ${intervalMs}ms buckets is ${buckets} points; the detector allows ${MAX_SERIES_POINTS}. Widen interval or shorten window.`,
    );
  }
  // A boundary needs `min_segment_size` points on each side and settles once
  // one more bucket follows, so a shorter series can never record a change.
  const minimum = 2 * changesMinSegmentSize(detection) + 1;
  if (buckets < minimum) {
    throw new DetectionConfigError(
      `a changes window of ${detection.window} at ${intervalMs}ms buckets is ${buckets} points; a change needs at least ${minimum} (2 × min_segment_size + 1) to settle. Widen window or shorten interval.`,
    );
  }
  return { intervalMs, interval, windowMs: buckets * intervalMs, minimumBuckets: minimum };
}

/** The detector's segment floor for the detection, as the detector clamps it. */
export function changesMinSegmentSize(detection: ResolvedDetectionChanges): number {
  return Math.max(3, Math.floor(detection.min_segment_size ?? DEFAULT_MIN_SEGMENT_SIZE));
}

/** The change kinds the detector places on single points rather than segment boundaries. */
export const TRANSIENT_CHANGE_KINDS: ReadonlySet<string> = new Set(['spike', 'dip']);

const INTERVAL_UNITS: readonly [ms: number, unit: TimeInterval['unit']][] = [
  [86_400_000, 'days'],
  [3_600_000, 'hours'],
  [60_000, 'minutes'],
  [1_000, 'seconds'],
  [1, 'milliseconds'],
];

/** A width in milliseconds as the largest unit that divides it exactly. */
function intervalFromMs(ms: number): TimeInterval {
  const [unitMs, unit] = INTERVAL_UNITS.find(([candidate]) => ms % candidate === 0)!;
  return { value: ms / unitMs, unit };
}

/**
 * Returns complete buckets ending at the last UTC grid boundary before the
 * occurrence ends. A workflow validation limit can shorten the range, down to
 * `minimumBuckets`.
 */
export function changesSeriesWindow(
  occurrence: Timerange,
  grid: ChangesGrid,
  lookbackLimitMs: number | null,
): Timerange {
  const end = floorToGrid(occurrence.end, grid.interval, 'UTC');
  return {
    start:
      end -
      detectionLookbackMs(grid.windowMs, lookbackLimitMs, grid.intervalMs, grid.minimumBuckets),
    end,
  };
}

/**
 * The group dimension names, checked against the columns the variant
 * generates: a dimension named like a finding, cursor, or verdict column
 * would be shadowed on the output.
 */
export function validateChangesGroupNames(detection: ResolvedDetectionChanges): string[] {
  const names = detectionGroupNames(detection);
  validateGroupNames(
    names,
    {
      columns: [
        ...Object.values(CHANGES_COLUMNS),
        ...Object.values(CHANGES_CURSOR_COLUMNS),
        ...Object.values(CHANGES_INTERNAL_COLUMNS),
        TIME_BUCKET,
        DETECTION_LEVEL_COLUMN,
        DETECTION_KIND_COLUMN,
      ],
    },
    "a changes detection's",
  );
  return names;
}

/** `_time_bucket` as the series' leading select item and its order, as `@expr/timeseries_query` lowers them. */
export const TIME_BUCKET_ITEM = q.cached.selectItem(q.cached.ident(TIME_BUCKET));
const TIME_BUCKET_ORDER: readonly QuerySortItemNode[] = [
  q.cached.sort(q.cached.ident(TIME_BUCKET)),
];

/**
 * The bucket series of a definition over the source `relation`, a
 * timeseries level over the source: the dimensions under their output names
 * and `value` as the series, grouped and ordered by `_time_bucket`. Built
 * when the instance node is constructed, with the statement bound once by
 * `build`; a kept instance node (`kept`) binds an `InstanceStatement`. Each
 * run passes its grid's bucket width ({@link changesSeriesRun}), and is
 * evaluated under the series window ({@link changesSeriesWindow}).
 */
export function changesSeries(
  build: QueryBuilder,
  node: ChangesDetectionNode,
  relation: DetectionSourceRelation,
  kept: boolean,
): NodeQueryRun<BoundStatement> {
  const { where } = node;
  return detectionSourceStatementRun(
    build,
    {
      relation,
      ...(where !== null && { where }),
      items: node.seriesItems,
      group_by: node.seriesGroupBy,
      order_by: TIME_BUCKET_ORDER,
    },
    'timeseries_query',
    kept,
  ).run;
}

/** A run of the bucket series `series` at `grid`'s bucket width. */
export function changesSeriesRun(
  series: NodeQueryRun<BoundStatement>,
  grid: ChangesGrid,
): NodeQueryRun<BoundStatement> {
  return { ...series, options: [{ resolution: { interval: grid.interval } }] };
}

/**
 * The densify after the bucket series, so a bucket no row fell in is a
 * `fill` reading (`null` skips it, `0` counts it) instead of a missing
 * point.
 */
export function changesDensify(
  detection: ResolvedDetectionChanges,
  groupBy: readonly string[],
): Expression {
  const densifyType: string = '@expr/densify';
  return {
    [densifyType]: {
      along: TIME_BUCKET,
      ...(groupBy.length > 0 && { by: [...groupBy] }),
      fill: detection.fill ?? null,
    },
  } as Expression;
}

/**
 * The statements of a changes detection, which its instance node exposes
 * to `@expr/changes_detect`: the bucket series steps, then the finding and
 * cursor statements.
 */
export interface ChangesSeriesStatements extends ChangesStatements {
  /** The series query and its densify on `grid`, as pipeline steps. */
  steps(grid: ChangesGrid): Expression[];
}

/**
 * The detector as the `@expr/changes` operator over the bucket series. It
 * reads the series value per group dimension, writes the annotation columns
 * under {@link CHANGES_COLUMNS} (the detector's `kind` as `change_type`, its
 * `provisional` flag under an internal name), and takes the authored knobs.
 * Under a workflow run the expression judges `provisional` at the window's
 * end, so a replayed occurrence settles the same findings.
 */
export function composeChangesAnnotation(
  detection: ResolvedDetectionChanges,
  groupBy: readonly string[],
): Expression {
  const changesType: string = '@expr/changes';
  return {
    [changesType]: {
      value: CHANGES_INTERNAL_COLUMNS.value,
      ...(groupBy.length > 0 && { by: [...groupBy] }),
      as: ANNOTATION_RENAMES,
      ...(detection.kinds !== undefined && { kinds: detection.kinds }),
      ...(detection.min_magnitude !== undefined && { min_magnitude: detection.min_magnitude }),
      ...(detection.min_segment_size !== undefined && {
        min_segment_size: detection.min_segment_size,
      }),
      ...(detection.seasonality !== undefined && { seasonality: detection.seasonality }),
    },
  } as Expression;
}
