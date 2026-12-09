import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionChanges } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { nodeQuerySQL } from '../../testing/node_query_sql.ts';
import { changesDetectionNode } from './detection_node.ts';
import {
  composeChangesAnnotation,
  changesDensify,
  changesGrid,
  changesSeries,
  changesSeriesRun,
  changesSeriesWindow,
  validateChangesGroupNames,
  type ChangesGrid,
} from './changes_evaluation.ts';

/** The series query of `detection` on `grid` over its own detection node, and its densify. */
function series(detection: ResolvedDetectionChanges, grid: ChangesGrid) {
  const node = changesDetectionNode(testInterning.cached, detection);
  return {
    query: changesSeriesRun(
      changesSeries(
        testInterning.cached,
        node,
        node.source.relation(testDialect, testInterning.cached),
        false,
      ),
      grid,
    ),
    densify: changesDensify(detection, node.groupBy.names),
  };
}

const MINUTE = 60_000;
const OCCURRENCE = {
  start: Date.UTC(2026, 7, 30, 12, 4, 30),
  end: Date.UTC(2026, 7, 30, 12, 9, 30),
};

const DETECTION: ResolvedDetectionChanges = {
  from: 'traces',
  where: "ServiceName != ''",
  group_by: 'ServiceName',
  value: 'quantile(0.95)(DurationMs)',
  window: '1h',
};

describe('changesGrid', () => {
  test('defaults the interval to the occurrence width and quantizes the window up', () => {
    expect(changesGrid({ ...DETECTION, window: '57m' }, OCCURRENCE)).toEqual({
      intervalMs: 5 * MINUTE,
      interval: { value: 5, unit: 'minutes' },
      windowMs: 60 * MINUTE,
      minimumBuckets: 11,
    });
  });

  test('an authored interval keeps its unit', () => {
    expect(changesGrid({ ...DETECTION, interval: '1h', window: '1d' }, OCCURRENCE)).toEqual({
      intervalMs: 60 * MINUTE,
      interval: { value: 1, unit: 'hours' },
      windowMs: 24 * 60 * MINUTE,
      minimumBuckets: 11,
    });
  });

  test('a window too short for a change to settle is a configuration error', () => {
    // Three 5-minute buckets: the default min_segment_size of 5 needs 11.
    expect(() => changesGrid({ ...DETECTION, window: '15m' }, OCCURRENCE)).toThrow(/at least 11/);
    expect(changesGrid({ ...DETECTION, window: '55m' }, OCCURRENCE).windowMs).toBe(55 * MINUTE);
  });

  test('an interval whose buckets differ in width is a configuration error', () => {
    for (const interval of ['7m', '5h', '48h']) {
      expect(() => changesGrid({ ...DETECTION, interval, window: '30d' }, OCCURRENCE)).toThrow(
        /does not divide a day evenly/,
      );
    }
    expect(
      changesGrid({ ...DETECTION, interval: '2d', window: '30d' }, OCCURRENCE).interval,
    ).toEqual({ value: 2, unit: 'days' });
  });

  test('a window past the detector series cap is a configuration error', () => {
    expect(() => changesGrid({ ...DETECTION, interval: '1s', window: '3h' }, OCCURRENCE)).toThrow(
      DetectionConfigError,
    );
  });
});

describe('changesSeriesWindow', () => {
  test('ends at the last complete calendar bucket at or before the occurrence end', () => {
    const grid = changesGrid(DETECTION, OCCURRENCE);
    // The occurrence ends at 12:09:30; the last complete 5-minute bucket is
    // [12:00, 12:05), so the series ends at 12:05.
    expect(changesSeriesWindow(OCCURRENCE, grid, null)).toEqual({
      start: Date.UTC(2026, 7, 30, 11, 5),
      end: Date.UTC(2026, 7, 30, 12, 5),
    });
  });

  test('bounds validation history to complete buckets without changing the grid', () => {
    const grid = changesGrid({ ...DETECTION, window: '2h' }, OCCURRENCE);
    const full = changesSeriesWindow(OCCURRENCE, grid, null);
    expect(changesSeriesWindow(OCCURRENCE, grid, 72 * MINUTE)).toEqual({
      start: full.end - 70 * MINUTE,
      end: full.end,
    });
    expect(changesSeriesWindow(OCCURRENCE, grid, 180 * MINUTE)).toEqual(full);
    expect(grid.windowMs).toBe(120 * MINUTE);
  });

  test('keeps enough validation history for a change to settle', () => {
    const grid = changesGrid({ ...DETECTION, interval: '1h', window: '1d' }, OCCURRENCE);
    const full = changesSeriesWindow(OCCURRENCE, grid, null);
    expect(changesSeriesWindow(OCCURRENCE, grid, 15 * MINUTE)).toEqual({
      start: full.end - 11 * 60 * MINUTE,
      end: full.end,
    });
  });

  test('derives the validation floor from min_segment_size', () => {
    const grid = changesGrid({ ...DETECTION, window: '2h', min_segment_size: 3 }, OCCURRENCE);
    const full = changesSeriesWindow(OCCURRENCE, grid, null);
    expect(changesSeriesWindow(OCCURRENCE, grid, 2 * MINUTE)).toEqual({
      start: full.end - 35 * MINUTE,
      end: full.end,
    });
  });

  test('an occurrence ending on a boundary includes the bucket ending there', () => {
    const grid = changesGrid(DETECTION, OCCURRENCE);
    const aligned = { start: Date.UTC(2026, 7, 30, 12), end: Date.UTC(2026, 7, 30, 12, 5) };
    expect(changesSeriesWindow(aligned, grid, null).end).toBe(Date.UTC(2026, 7, 30, 12, 5));
  });
});

describe('changesSeries', () => {
  test('a fixed-width timeseries query over the source, densified per series', () => {
    const grid = changesGrid(DETECTION, OCCURRENCE);
    const { query, densify } = series({ ...DETECTION, fill: 0 }, grid);
    expect({
      sql: nodeQuerySQL(query).sql,
      options: query.options![0],
      densify,
    }).toMatchInlineSnapshot(`
      {
        "densify": {
          "@expr/densify": {
            "along": "_time_bucket",
            "by": [
              "ServiceName",
            ],
            "fill": 0,
          },
        },
        "options": {
          "resolution": {
            "interval": {
              "unit": "minutes",
              "value": 5,
            },
          },
        },
        "sql": "SELECT _time_bucket, ServiceName AS ServiceName, quantile(0.95)(DurationMs) AS changes_value FROM traces WHERE ServiceName != '' GROUP BY _time_bucket, ServiceName ORDER BY _time_bucket",
      }
    `);
  });

  test('an ungrouped series has no group_by and no densify series', () => {
    const grid = changesGrid(DETECTION, OCCURRENCE);
    const { group_by: _ignored, ...ungrouped } = DETECTION;
    const { query, densify } = series(ungrouped, grid);
    expect({ sql: nodeQuerySQL(query).sql, densify }).toMatchInlineSnapshot(`
      {
        "densify": {
          "@expr/densify": {
            "along": "_time_bucket",
            "fill": null,
          },
        },
        "sql": "SELECT _time_bucket, quantile(0.95)(DurationMs) AS changes_value FROM traces WHERE ServiceName != '' GROUP BY _time_bucket ORDER BY _time_bucket",
      }
    `);
  });
});

describe('validateChangesGroupNames', () => {
  test('rejects a dimension named like a generated column', () => {
    expect(() => validateChangesGroupNames({ ...DETECTION, group_by: 'change_boundary' })).toThrow(
      DetectionConfigError,
    );
    expect(() => validateChangesGroupNames({ ...DETECTION, group_by: 'kind' })).toThrow(
      DetectionConfigError,
    );
    expect(validateChangesGroupNames(DETECTION)).toEqual(['ServiceName']);
  });
});

describe('composeChangesAnnotation', () => {
  test('runs the detector over the series value per dimension with the output names', () => {
    expect(
      composeChangesAnnotation({ ...DETECTION, kinds: ['step'], min_magnitude: 2 }, [
        'ServiceName',
      ]),
    ).toEqual({
      '@expr/changes': {
        value: 'changes_value',
        by: ['ServiceName'],
        as: {
          kind: 'change_type',
          direction: 'change_direction',
          magnitude: 'change_magnitude',
          severity: 'change_severity',
          provisional: 'noemata.internal.changes.provisional',
          value_before: 'change_value_before',
          value_after: 'change_value_after',
        },
        kinds: ['step'],
        min_magnitude: 2,
      },
    });
  });
});
