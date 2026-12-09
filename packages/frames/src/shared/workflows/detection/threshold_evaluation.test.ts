import { float64, utf8 } from '@uwdata/flechette';
import { describe, expect, test } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { Table } from '@noemata/table/table.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ResolvedDetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { inMemorySchemas } from '../../db/in_memory_schema.ts';
import { InstanceStatement, statementQuery } from '../../db/instance_statement.ts';
import { nodeQuerySQL } from '../../testing/node_query_sql.ts';
import { thresholdDetectionNode } from './detection_node.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';
import {
  thresholdColumns,
  thresholdConditions,
  thresholdEvaluation,
  thresholdItems,
  thresholdLevels,
  thresholdLimit,
  type ThresholdLevels,
} from './threshold_evaluation.ts';

/** Returns the evaluation of `detection` in `dialect`, with instance-statement reuse when `kept`. */
function evaluation(
  detection: ResolvedDetectionThreshold,
  kept = false,
  dialect: QueryDialect = testDialect,
) {
  const node = thresholdDetectionNode(testInterning.cached, detection);
  const levels =
    detection.alert === undefined
      ? null
      : thresholdLevels(testInterning.cached, detection.alert, node);
  return thresholdEvaluation(
    testInterning.cached,
    node,
    thresholdItems(testInterning.cached, node, [], levels),
    thresholdLimit(testInterning.cached, detection),
    dialect,
    kept,
  );
}

function evaluationSQL(detection: ResolvedDetectionThreshold): string {
  return nodeQuerySQL(evaluation(detection).run).sql;
}

describe('thresholdEvaluation', () => {
  test('an alerting evaluation selects the instance key last, and an unalerted one does not', () => {
    const detection: ResolvedDetectionThreshold = {
      emit: { log: {} },
      from: 'traces',
      group_by: ['ServiceName', 'SpanName'],
      value: 'avg(Duration)',
    };
    const node = thresholdDetectionNode(testInterning.cached, detection);
    const alert = { levels: { warning: { above: 1 } } };
    const columns = (levels: ThresholdLevels | null) => thresholdColumns(node, [], levels);
    const alertingSQL = evaluationSQL({ ...detection, alert });
    expect({
      unalerted: columns(null),
      alerting: columns(thresholdLevels(testInterning.cached, alert, node)).slice(-2),
      unalertedSQL: evaluationSQL(detection).includes(ALERT_KEY_COLUMN),
      alertingSQL: alertingSQL.slice(alertingSQL.indexOf('AS value, ') + 'AS value, '.length),
    }).toMatchInlineSnapshot(`
      {
        "alerting": [
          "value",
          "noemata.internal.alert.key",
        ],
        "alertingSQL": "concat(CASE WHEN ServiceName IS NULL THEN '~null' WHEN toString(ServiceName) = '' THEN '~empty' ELSE replaceAll(replaceAll(toString(ServiceName), '~', '~~'), ',', '~,') END, ',', CASE WHEN SpanName IS NULL THEN '~null' WHEN toString(SpanName) = '' THEN '~empty' ELSE replaceAll(replaceAll(toString(SpanName), '~', '~~'), ',', '~,') END) AS \`noemata.internal.alert.key\` FROM traces GROUP BY ServiceName, SpanName",
        "unalerted": [
          "ServiceName",
          "SpanName",
          "value",
        ],
        "unalertedSQL": false,
      }
    `);
  });

  test('binds one instance statement for every run of a kept node', () => {
    const { run, statement } = evaluation(
      { emit: { log: {} }, from: 'traces', value: 'avg(Duration)' },
      true,
    );
    const end = Date.UTC(2026, 7, 30, 12);
    const lower = (offset: number) =>
      run.query.lower(
        run,
        {
          timerange: { start: end + offset - 60_000, end: end + offset },
          filtered: false,
          timezone: 'UTC',
          now: end + offset,
          roundTimerange: false,
        },
        testDialect,
      ).instanceStatement;
    expect({
      instance: statement instanceof InstanceStatement,
      runs: [lower(0) === statement, lower(60_000) === statement],
    }).toEqual({ instance: true, runs: [true, true] });
  });

  test('lowers comparator levels to flag columns beside the grouped reading', () => {
    expect(
      evaluationSQL({
        emit: { log: {} },
        from: 'traces',
        where: "StatusCode != ''",
        group_by: 'ServiceName',
        value: 'EntryErrorRate',
        require: 'EntryRequestCount >= 20',
        order_by: { by: { EntryErrorRate: 'DESC' } },
        limit: 500,
        alert: {
          levels: {
            warning: { enter: { above: 0.05 }, leave: { below: 0.03 } },
            critical: { above: 0.2 },
          },
        },
      }),
    ).toMatchInlineSnapshot(
      `"SELECT ServiceName AS ServiceName, EntryErrorRate AS value, 1 AS \`noemata.internal.alert.present\`, coalesce(EntryErrorRate > 0.2 AND EntryRequestCount >= 20, 0) AS \`noemata.internal.alert.enter.critical\`, NOT coalesce(EntryErrorRate > 0.2, 0) AS \`noemata.internal.alert.leave.critical\`, coalesce(EntryErrorRate > 0.05 AND EntryRequestCount >= 20, 0) AS \`noemata.internal.alert.enter.warning\`, coalesce(EntryErrorRate < 0.03, 0) AS \`noemata.internal.alert.leave.warning\`, 0 AS \`noemata.internal.alert.enter.info\`, 1 AS \`noemata.internal.alert.leave.info\`, CASE WHEN ServiceName IS NULL THEN '~null' WHEN toString(ServiceName) = '' THEN '~empty' ELSE replaceAll(replaceAll(toString(ServiceName), '~', '~~'), ',', '~,') END AS \`noemata.internal.alert.key\` FROM traces WHERE StatusCode != '' GROUP BY ServiceName ORDER BY EntryErrorRate DESC LIMIT 500"`,
    );
  });

  test('band comparators with a require guard and an ungrouped reading lower without a group_by clause', () => {
    expect(
      evaluationSQL({
        emit: { log: {} },
        from: 'traces',
        value: 'avg(Duration)',
        require: 'count() > 10',
        alert: {
          levels: {
            warning: { between: [1, 2] },
            critical: { outside: [0, 5] },
          },
        },
      }),
    ).toMatchInlineSnapshot(
      `"SELECT avg(Duration) AS value, 1 AS \`noemata.internal.alert.present\`, coalesce((avg(Duration) < 0 OR avg(Duration) > 5) AND count() > 10, 0) AS \`noemata.internal.alert.enter.critical\`, NOT coalesce(avg(Duration) < 0 OR avg(Duration) > 5, 0) AS \`noemata.internal.alert.leave.critical\`, coalesce(avg(Duration) >= 1 AND avg(Duration) <= 2 AND count() > 10, 0) AS \`noemata.internal.alert.enter.warning\`, NOT coalesce(avg(Duration) >= 1 AND avg(Duration) <= 2, 0) AS \`noemata.internal.alert.leave.warning\`, 0 AS \`noemata.internal.alert.enter.info\`, 1 AS \`noemata.internal.alert.leave.info\`, '~' AS \`noemata.internal.alert.key\` FROM traces"`,
    );
  });

  test('levels that are plain comparators leave the flags to the alert transition', () => {
    const alerts: ReadonlyArray<NonNullable<ResolvedDetectionThreshold['alert']>> = [
      { levels: { warning: { between: [1, 2] }, critical: { outside: [0, 5] } } },
      { levels: { critical: { above: 0.2 } } },
      { levels: { info: { below: 300 } }, limit: 5 },
    ];
    const sql = alerts.map((alert) =>
      evaluationSQL({
        emit: { log: {} },
        from: 'traces',
        group_by: 'ServiceName',
        value: 'avg(Duration)',
        alert,
      }),
    );
    expect({ sql: sql[0], shared: sql.every((text) => text === sql[0]) }).toMatchInlineSnapshot(`
      {
        "shared": true,
        "sql": "SELECT ServiceName AS ServiceName, avg(Duration) AS value, CASE WHEN ServiceName IS NULL THEN '~null' WHEN toString(ServiceName) = '' THEN '~empty' ELSE replaceAll(replaceAll(toString(ServiceName), '~', '~~'), ',', '~,') END AS \`noemata.internal.alert.key\` FROM traces GROUP BY ServiceName",
      }
    `);
  });

  test('the in-memory engine plans the flags of each comparator kind, with and without require', () => {
    const tables = new Map([
      [
        'readings',
        Table.fromArrays(
          { Host: ['a'], Used: [0.5] },
          { types: { Host: utf8(), Used: float64() } },
        ),
      ],
    ]);
    const alerts: Record<string, NonNullable<ResolvedDetectionThreshold['alert']>> = {
      above: { levels: { critical: { above: 1 } } },
      below: { levels: { warning: { enter: { below: 1 }, leave: { above: 2 } } } },
      between: { levels: { info: { between: [1, 2] } } },
      outside: { levels: { critical: { outside: [1, 2] }, warning: { above: 3 } } },
    };
    const refusals = Object.entries(alerts).flatMap(([kind, alert]) =>
      [undefined, 'count() > 1 AND any(Used) IS NOT NULL'].flatMap((require) => {
        const { plan } = planInMemoryQuery(
          statementQuery(
            evaluation(
              {
                from: 'readings',
                group_by: 'Host',
                value: 'max(Used)',
                ...(require !== undefined && { require }),
                alert,
              },
              false,
              clickhouseDialect,
            ).statement,
          ),
          inMemorySchemas(tables),
          {},
          clickhouseDialect,
        );
        return 'remote' in plan ? [{ kind, require, reason: plan.remote.reason }] : [];
      }),
    );
    expect(refusals).toEqual([]);
  });

  test('a recording detector (no alert) lowers only the group and value columns', () => {
    expect(
      evaluationSQL({
        from: 'hostmetrics',
        group_by: ['HostName', 'Mountpoint'],
        value: 'FsUsedShare',
      }),
    ).toMatchInlineSnapshot(
      `"SELECT HostName AS HostName, Mountpoint AS Mountpoint, FsUsedShare AS value FROM hostmetrics GROUP BY HostName, Mountpoint"`,
    );
  });

  test('does not project recommendation attributes into the source aggregation', () => {
    expect(
      evaluationSQL({
        from: 'metrics',
        value: 'avg(Usage)',
        recommend: {
          title: { literal: 'Review' },
          body: { literal: 'Lower the request.' },
          attributes: { savings: { sql: '1 - value' } },
        },
      }),
    ).toMatchInlineSnapshot(`"SELECT avg(Usage) AS value FROM metrics"`);
  });

  test('a structured source is a nested level and a query source an external table', () => {
    const structured = evaluation({
      from: { from: 'traces', select: ['ServiceName', { as: { Errors: 'countIf(IsError)' } }] },
      group_by: 'ServiceName',
      value: 'sum(Errors)',
    }).run;
    const expression = evaluation({
      from: { '@expr/query': { sql: 'SELECT 1 AS x' } },
      value: 'max(x)',
    }).run;
    expect({
      structured: {
        ...nodeQuerySQL(structured),
        levels: structured.query.queryLevels.map((l) => l.parent),
      },
      expression: {
        ...nodeQuerySQL(expression),
        levels: expression.query.queryLevels.map((l) => l.parent),
      },
    }).toMatchInlineSnapshot(`
      {
        "expression": {
          "levels": [
            null,
          ],
          "sql": "SELECT max(x) AS value FROM __inline_from",
          "tables": [
            "__inline_from",
          ],
        },
        "structured": {
          "levels": [
            null,
            0,
          ],
          "sql": "SELECT ServiceName AS ServiceName, sum(Errors) AS value FROM (SELECT ServiceName, countIf(IsError) AS Errors FROM traces) GROUP BY ServiceName",
          "tables": [],
        },
      }
    `);
  });
});

describe('thresholdConditions', () => {
  test('each configured level maps to its enter comparator', () => {
    expect(
      thresholdConditions({
        levels: {
          warning: { enter: { above: 0.05 }, leave: { below: 0.03 } },
          critical: { above: 0.2 },
        },
      }),
    ).toEqual({
      critical: { comparator: { above: 0.2 } },
      warning: { comparator: { above: 0.05 } },
    });
  });
});
