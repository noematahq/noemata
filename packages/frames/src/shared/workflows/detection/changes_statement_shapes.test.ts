import { describe, expect, test } from 'vitest';
import type { ResolvedDetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { parameterizedViewOf } from '../../testing/view_fixtures.ts';
import { changesGrid, changesMinSegmentSize } from './changes_evaluation.ts';
import type { ChangesInstanceNode } from './detection_instance_node.ts';
import {
  INPUT,
  RUN,
  instanceOf,
  isInstanceStatement,
  keptShapes,
  stageInstanceStatements,
  stageStatements,
  stepQuery,
} from './testing/statement_shapes.ts';

const VIEW = parameterizedViewOf({});

/** The occurrence window of the runs. */
const OCCURRENCE = { start: RUN.occurrence.ms - 5 * 60_000, end: RUN.occurrence.ms };

/** The authored structure every changes detection of a test shares. */
const AUTHORED = {
  from: 'traces',
  where: "ServiceName != ''",
  group_by: 'ServiceName',
  value: 'quantile(0.95)(DurationMs)',
} as const satisfies Partial<ResolvedDetectionChanges>;

/** The level predicates of the alerting detections. */
const LEVELS = {
  critical: "change_type = 'step' AND change_magnitude > 3",
  warning: "change_type = 'step'",
};

/**
 * Configurations that differ in the window, the bucket interval, the
 * detector's knobs, the fill and the levels' limit. The level predicates are
 * authored structure and equal across them.
 */
const CONFIGURATIONS: ReadonlyArray<Omit<ResolvedDetectionChanges, keyof typeof AUTHORED>> = [
  { window: '2h', alert: { levels: LEVELS } },
  { window: '6h', interval: '15m', kinds: ['step'], alert: { levels: LEVELS } },
  { window: '1d', interval: '1h', min_segment_size: 5, fill: 0, alert: { levels: LEVELS } },
  { window: '3h', min_magnitude: 2, kinds: ['spike', 'dip'], alert: { levels: LEVELS } },
];

/** The statements of the changes detection `detection` at {@link OCCURRENCE}. */
function statements(detection: ResolvedDetectionChanges) {
  const instance = instanceOf({ changes: detection }, VIEW) as ChangesInstanceNode;
  const grid = changesGrid(detection, OCCURRENCE);
  return {
    series: stepQuery(instance.series(grid)),
    unrecorded: stepQuery(
      instance.unrecorded(INPUT, INPUT, {
        segmentToleranceMs: changesMinSegmentSize(detection) * grid.intervalMs,
        intervalMs: grid.intervalMs,
      }),
    ),
    cursors: stepQuery(instance.cursors(INPUT, INPUT, OCCURRENCE.end - grid.windowMs)),
    ...stageStatements(instance.stages()),
    ...(instance.emits !== null && stageStatements({ emits: instance.emits }, 'settled ')),
  };
}

describe('changes statement shapes', () => {
  test('detections that differ only in configuration share every kept statement', () => {
    const shapes = keptShapes(CONFIGURATIONS, (configuration) =>
      statements({ ...AUTHORED, ...configuration }),
    );
    // The series, the unrecorded findings, the cursors, the predicate flags,
    // the alert machine and the transition record.
    expect(shapes).toEqual({
      series: 1,
      unrecorded: 1,
      cursors: 1,
      'query 0': 1,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
    });
  });

  test('the configured levels change the predicate flags only', () => {
    const levels = [
      LEVELS,
      { warning: LEVELS.warning },
      { info: LEVELS.warning },
      { critical: LEVELS.critical, info: "change_type = 'spike'" },
    ];
    const shapes = keptShapes(levels, (configured) =>
      statements({ ...AUTHORED, window: '2h', alert: { levels: configured } }),
    );
    expect(shapes).toEqual({
      series: 1,
      unrecorded: 1,
      cursors: 1,
      // The predicates are authored SQL, which the flags query projects.
      'query 0': 4,
      'machine 0 held': 1,
      'machine 0 output': 1,
      'machine 0 state': 1,
      'machine 0 transition': 1,
      'emit 0.0': 1,
      'settled emit 0.0': 1,
    });
  });

  test('a kept node passes an instance statement in every run', () => {
    const detection = { ...AUTHORED, ...CONFIGURATIONS[0]! };
    const grid = changesGrid(detection, OCCURRENCE);
    const statements = (kept: boolean) => {
      const instance = instanceOf({ changes: detection }, VIEW, kept) as ChangesInstanceNode;
      const tolerance = { segmentToleranceMs: grid.intervalMs, intervalMs: grid.intervalMs };
      return {
        series: isInstanceStatement(instance.series(grid)),
        unrecorded: isInstanceStatement(instance.unrecorded(INPUT, INPUT, tolerance)),
        cursors: isInstanceStatement(instance.cursors(INPUT, INPUT, OCCURRENCE.start)),
        // The predicate flags.
        ...stageInstanceStatements(instance.stages()),
      };
    };
    expect({ kept: statements(true), run: statements(false) }).toEqual({
      kept: { series: true, unrecorded: true, cursors: true, 'query 0': true },
      run: { series: false, unrecorded: false, cursors: false, 'query 0': false },
    });
  });
});
