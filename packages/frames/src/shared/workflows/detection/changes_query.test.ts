import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { lowerNodeQuery, nodeQuerySQL } from '../../testing/node_query_sql.ts';
import type { NodeQueryStep } from '../../blocks/nodes/expressions/query/node_query.ts';
import { InstanceStatement } from '../../db/instance_statement.ts';
import {
  CHANGES_PARAMETERS,
  changesCursorsRun,
  changesFindingStatements,
  changesGroupParts,
  changesOutputColumns,
  changesUnrecordedRun,
  type ChangesGroupParts,
  type ChangesTolerance,
} from './changes_query.ts';

const ANNOTATED = { '@expr/literal': 'annotated' };
const FOUND = { '@expr/literal': 'found' };
const PRIOR = { '@expr/literal': 'prior' };
const MINUTE = 60_000;

/** The finding statements over `parts` of a node that a run builds. */
const statements = (parts: ChangesGroupParts) =>
  changesFindingStatements(testInterning.cached, parts, false);

/** A run of the unrecorded findings statement over `parts`. */
const unrecorded = (parts: ChangesGroupParts, tolerance: ChangesTolerance) =>
  changesUnrecordedRun(statements(parts).unrecorded, ANNOTATED, PRIOR, tolerance);

/** A run of the cursors statement over `parts`. */
const cursors = (parts: ChangesGroupParts, windowStartMs: number) =>
  changesCursorsRun(statements(parts).cursors, FOUND, PRIOR, windowStartMs);

describe('changesUnrecordedRun and changesCursorsRun', () => {
  test('the unrecorded findings left-join the cursors null-safely past the tolerance', () => {
    const run = unrecorded(changesGroupParts(testInterning.cached, ['ServiceName']), {
      segmentToleranceMs: 5 * MINUTE,
      intervalMs: MINUTE,
    });
    expect({ ...nodeQuerySQL(run), settings: run.query.settings }).toMatchInlineSnapshot(`
      {
        "settings": {
          "clickhouse": {
            "join_use_nulls": 1,
          },
        },
        "sql": "SELECT f.ServiceName AS ServiceName, f.change_boundary AS change_boundary, f.change_type AS change_type, f.change_direction AS change_direction, f.change_magnitude AS change_magnitude, f.change_severity AS change_severity, f.change_value_before AS change_value_before, f.change_value_after AS change_value_after, f.\`noemata.internal.changes.boundary_ms\` AS \`noemata.internal.changes.boundary_ms\` FROM (SELECT ServiceName AS ServiceName, concat(substring(formatDateTime(toDateTime64(_time_bucket, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z') AS change_boundary, toUnixTimestamp64Milli(toDateTime64(_time_bucket, 3, 'UTC')) AS \`noemata.internal.changes.boundary_ms\`, change_type AS change_type, change_direction AS change_direction, change_magnitude AS change_magnitude, change_severity AS change_severity, change_value_before AS change_value_before, change_value_after AS change_value_after FROM __inline_from WHERE change_type IS NOT NULL AND \`noemata.internal.changes.provisional\` = false) AS f LEFT JOIN __inline_left_join_from AS p ON f.ServiceName IS NOT DISTINCT FROM p.ServiceName WHERE p.cursor IS NULL OR f.\`noemata.internal.changes.boundary_ms\` >= p.cursor + CASE WHEN f.change_type IN ('spike', 'dip') THEN {_changes_interval_ms:Int64} ELSE {_changes_segment_ms:Int64} END",
        "tables": [
          "__inline_from",
          "__inline_left_join_from",
        ],
      }
    `);
  });

  test('the cursors move to each series newest boundary and drop those behind the window', () => {
    const run = cursors(changesGroupParts(testInterning.cached, ['ServiceName']), 1_000);
    expect({
      ...nodeQuerySQL(run),
      levels: run.query.queryLevels.map((level) => level.parent),
    }).toMatchInlineSnapshot(`
      {
        "levels": [
          null,
          0,
        ],
        "sql": "SELECT coalesce(n.ServiceName, p.ServiceName) AS ServiceName, CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END AS cursor FROM (SELECT ServiceName AS ServiceName, max(\`noemata.internal.changes.boundary_ms\`) AS cursor FROM __inline_from_from GROUP BY ServiceName) AS n FULL JOIN __inline_full_join_from AS p ON n.ServiceName IS NOT DISTINCT FROM p.ServiceName WHERE CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END >= {_changes_window_start_ms:Int64}",
        "tables": [
          "__inline_from_from",
          "__inline_full_join_from",
        ],
      }
    `);
  });

  test('an ungrouped detection joins on true and takes one newest boundary', () => {
    const parts = changesGroupParts(testInterning.cached, []);
    expect({
      unrecorded: nodeQuerySQL(unrecorded(parts, { segmentToleranceMs: 5, intervalMs: 1 })).sql,
      cursors: nodeQuerySQL(cursors(parts, 0)).sql,
    }).toMatchInlineSnapshot(`
      {
        "cursors": "SELECT CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END AS cursor FROM (SELECT max(\`noemata.internal.changes.boundary_ms\`) AS cursor FROM __inline_from_from) AS n FULL JOIN __inline_full_join_from AS p ON true WHERE CASE WHEN n.cursor IS NOT NULL THEN n.cursor ELSE p.cursor END >= {_changes_window_start_ms:Int64}",
        "unrecorded": "SELECT f.change_boundary AS change_boundary, f.change_type AS change_type, f.change_direction AS change_direction, f.change_magnitude AS change_magnitude, f.change_severity AS change_severity, f.change_value_before AS change_value_before, f.change_value_after AS change_value_after, f.\`noemata.internal.changes.boundary_ms\` AS \`noemata.internal.changes.boundary_ms\` FROM (SELECT concat(substring(formatDateTime(toDateTime64(_time_bucket, 3, 'UTC'), '%Y-%m-%dT%H:%i:%S.%f', 'UTC'), 1, 23), 'Z') AS change_boundary, toUnixTimestamp64Milli(toDateTime64(_time_bucket, 3, 'UTC')) AS \`noemata.internal.changes.boundary_ms\`, change_type AS change_type, change_direction AS change_direction, change_magnitude AS change_magnitude, change_severity AS change_severity, change_value_before AS change_value_before, change_value_after AS change_value_after FROM __inline_from WHERE change_type IS NOT NULL AND \`noemata.internal.changes.provisional\` = false) AS f LEFT JOIN __inline_left_join_from AS p ON true WHERE p.cursor IS NULL OR f.\`noemata.internal.changes.boundary_ms\` >= p.cursor + CASE WHEN f.change_type IN ('spike', 'dip') THEN {_changes_interval_ms:Int64} ELSE {_changes_segment_ms:Int64} END",
      }
    `);
  });
});

describe('changes statements occurrences', () => {
  /** The statement and the parameter values of `step`, lowered as a run lowers it. */
  const lowered = (step: NodeQueryStep) => {
    const { node, context } = lowerNodeQuery(
      step,
      { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: MINUTE } },
      testDialect,
    );
    return { node, values: context.values };
  };

  test('bind one statement per definition and pass each occurrence its values as parameters', () => {
    const parts = changesGroupParts(testInterning.cached, ['ServiceName']);
    const [first, second] = [
      { segmentToleranceMs: 5 * MINUTE, intervalMs: MINUTE },
      { segmentToleranceMs: 10 * MINUTE, intervalMs: 2 * MINUTE },
    ].map((tolerance) => lowered(unrecorded(parts, tolerance)));
    const [early, late] = [0, MINUTE].map((windowStartMs) =>
      lowered(cursors(parts, windowStartMs)),
    );
    expect({
      unrecorded: first!.node === second!.node,
      cursors: early!.node === late!.node,
      values: [first!.values, second!.values, early!.values, late!.values],
    }).toEqual({
      unrecorded: true,
      cursors: true,
      values: [
        {
          [CHANGES_PARAMETERS.interval]: MINUTE,
          [CHANGES_PARAMETERS.segment]: 5 * MINUTE,
        },
        {
          [CHANGES_PARAMETERS.interval]: 2 * MINUTE,
          [CHANGES_PARAMETERS.segment]: 10 * MINUTE,
        },
        { [CHANGES_PARAMETERS.windowStart]: 0 },
        { [CHANGES_PARAMETERS.windowStart]: MINUTE },
      ],
    });
  });

  test('a kept node binds instance statements, which every occurrence passes', () => {
    const parts = changesGroupParts(testInterning.cached, []);
    const kept = changesFindingStatements(testInterning.cached, parts, true);
    const tolerance = { segmentToleranceMs: 5 * MINUTE, intervalMs: MINUTE };
    const lower = (step: NodeQueryStep) =>
      lowerNodeQuery(
        step,
        { timezone: 'UTC', roundTimerange: false, timerange: { start: 0, end: MINUTE } },
        testDialect,
      ).instanceStatement;
    expect({
      unrecorded: [
        kept.unrecorded instanceof InstanceStatement,
        lower(changesUnrecordedRun(kept.unrecorded, ANNOTATED, PRIOR, tolerance)) ===
          kept.unrecorded,
      ],
      cursors: [
        kept.cursors instanceof InstanceStatement,
        lower(changesCursorsRun(kept.cursors, FOUND, PRIOR, MINUTE)) === kept.cursors,
      ],
    }).toEqual({ unrecorded: [true, true], cursors: [true, true] });
  });
});

describe('changesOutputColumns', () => {
  test('the dimensions, the boundary, and the public finding columns', () => {
    expect(changesOutputColumns(['ServiceName'])).toEqual([
      'ServiceName',
      'change_boundary',
      'change_type',
      'change_direction',
      'change_magnitude',
      'change_severity',
      'change_value_before',
      'change_value_after',
    ]);
  });
});
