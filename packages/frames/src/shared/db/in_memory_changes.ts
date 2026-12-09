import { bool, float64, utf8, type DataType } from '@uwdata/flechette';
import type { InMemoryChanges } from '@noemata/sql/plan/query_plan.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import {
  isChangeKind,
  type ChangeKind,
} from '@noemata/frames-schema/blocks/nodes/expressions/changes/change_kind.ts';
import { collectSeriesGroups, stripCodec } from '../blocks/nodes/expressions/series_input.ts';
import { medianSpacing } from '../blocks/nodes/expressions/changes/stat.ts';
import {
  DEFAULT_MIN_SEGMENT_SIZE,
  detectChanges,
  type DetectedChange,
} from '../blocks/nodes/expressions/changes/detect_changes.ts';
import { InMemoryParameterTypeError } from './in_memory_parameter_type_error.ts';
import type { InMemoryPlanProgram } from './in_memory_plan_program.ts';

const EXPRESSION = '@expr/changes';

/**
 * The annotation columns in `IN_MEMORY_CHANGES_ANNOTATIONS` order: each
 * column's Arrow type, whether it inherits the value column's presentation
 * meta, and the cell it reads from a change.
 */
const ANNOTATION_COLUMNS: readonly (readonly [
  type: () => DataType,
  valueMeta: boolean,
  cell: (change: DetectedChange) => unknown,
])[] = [
  [utf8, false, (change) => change.kind],
  [utf8, false, (change) => change.direction],
  [float64, false, (change) => change.magnitude],
  [utf8, false, (change) => change.severity],
  [bool, false, (change) => change.provisional],
  [float64, true, (change) => change.valueBefore],
  [float64, true, (change) => change.valueAfter],
];

/**
 * Runs a position-bound `changes` operation over `from`. It detects changes
 * in each `by` series and appends the annotation columns under their output
 * names. Every input row passes through unchanged and in its original order.
 * The annotation columns are null except on rows where a change lands.
 *
 * When two changes land on the same row (a masked transient on a segment
 * boundary), the larger magnitude wins, so a row carries at most one
 * annotation. Rows with a null or non-finite axis or value cell cannot carry
 * a change but still pass through. See {@link detectChanges} for the
 * detection itself.
 */
export function executeInMemoryChanges(
  from: Table,
  operation: InMemoryChanges<number>,
  program: InMemoryPlanProgram,
): Table {
  const now = program.parameter(operation.now_parameter);
  if (typeof now !== 'number') {
    throw new InMemoryParameterTypeError(operation.now_parameter, 'number');
  }
  const { names } = from;
  const value = names[operation.value]!;
  const groups = collectSeriesGroups(from, {
    value,
    along: names[operation.along]!,
    by: operation.by.map((position) => names[position]!),
    expression: EXPRESSION,
  });
  const minSegmentSize = Math.max(
    3,
    Math.floor(operation.min_segment_size ?? DEFAULT_MIN_SEGMENT_SIZE),
  );
  const kinds = operation.kinds === null ? undefined : changeKinds(operation.kinds);

  const annotations: (DetectedChange | null)[] = new Array<DetectedChange | null>(
    from.numRows,
  ).fill(null);
  for (const group of groups) {
    const detected = detectChanges(group.x, group.y, {
      kinds,
      minMagnitude: operation.min_magnitude ?? undefined,
      maxChanges: operation.max_changes ?? undefined,
      minSegmentSize: operation.min_segment_size ?? undefined,
      seasonality: operation.seasonality ?? undefined,
    });
    const intervalMs = operation.time_axis ? medianSpacing(group.x) : null;
    for (const change of detected) {
      const row = group.rows[change.index];
      const annotated =
        change.provisional && isSettled(group.x[change.index], intervalMs, minSegmentSize, now)
          ? { ...change, provisional: false }
          : change;
      const standing = annotations[row];
      if (standing === null || annotated.magnitude > standing.magnitude) {
        annotations[row] = annotated;
      }
    }
  }

  const valueMeta = stripCodec(from.columnMeta[value]);
  const columns: [string, Column][] = names.map((name) => [name, from.getChild(name)]);
  ANNOTATION_COLUMNS.forEach(([type, inheritsValueMeta, cell], index) => {
    columns.push([
      operation.outputs[index]!,
      Column.fromArray(
        annotations.map((change) => (change === null ? null : cell(change))),
        type(),
        inheritsValueMeta ? valueMeta : undefined,
      ),
    ]);
  });

  return Table.fromColumns(columns, from.meta);
}

function changeKinds(kinds: readonly string[]): ChangeKind[] {
  return kinds.map((kind) => {
    if (!isChangeKind(kind)) {
      throw new Error(`${EXPRESSION}: unknown change kind "${kind}"`);
    }
    return kind;
  });
}

/**
 * Whether a change flagged provisional by detection is in fact settled:
 * its trailing evidence lies entirely in the past, so no future bucket
 * can re-label it. Detection flags edge truncation, but on a time axis
 * only the truncation that reaches the wall clock is live — a change
 * deep in a historical window sits at a display crop, not at now, and a
 * leading-edge change's missing context is history that exists beyond
 * the window. `intervalMs` is `null` off the time axis (a fixture, a
 * numeric axis), where the edge-truncation flag stands as-is.
 */
function isSettled(
  changeX: number,
  intervalMs: number | null,
  minSegmentSize: number,
  nowMs: number,
): boolean {
  if (intervalMs === null || !(intervalMs > 0)) {
    return false;
  }
  // The last evidence bucket starts `minSegmentSize` intervals after the
  // change and is complete one interval later.
  return changeX + (minSegmentSize + 1) * intervalMs <= nowMs;
}
