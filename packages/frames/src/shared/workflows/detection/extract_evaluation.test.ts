import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { ResolvedDetectionExtract } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { nodeQuerySQL } from '../../testing/node_query_sql.ts';
import { extractEvaluation, extractLimit } from './extract_evaluation.ts';
import { extractDetectionNode } from './detection_node.ts';

function evaluationSQL(detection: Omit<ResolvedDetectionExtract, 'emit'>): string {
  const resolved = { ...detection, emit: { log: {} } };
  return nodeQuerySQL(
    extractEvaluation(
      testInterning.cached,
      extractDetectionNode(testInterning.cached, resolved),
      extractLimit(testInterning.cached, resolved),
      testDialect,
      false,
    ).run,
  ).sql;
}

describe('extractEvaluation', () => {
  test('a bare copy is one query over the source', () => {
    expect(evaluationSQL({ from: 'logs' })).toMatchInlineSnapshot(`"SELECT * FROM logs"`);
  });

  test('a limit without order_by defaults to source time descending', () => {
    expect(
      evaluationSQL({
        from: 'logs',
        where: 'SeverityLevel >= 13',
        select: ['_ts', 'Body'],
        limit: 100,
      }),
    ).toMatchInlineSnapshot(
      `"SELECT _ts, Body FROM logs WHERE SeverityLevel >= 13 ORDER BY _ts DESC LIMIT 100"`,
    );
  });

  test('a summarizing group_by gets no source-time order default', () => {
    // `_ts` does not survive the aggregation, so ordering by it would be
    // invalid SQL; a capped summary is only ordered when the author says how.
    expect(
      evaluationSQL({
        from: 'logs',
        select: [{ as: { ServiceName: 'ServiceName' } }, { as: { rows: 'count(*)' } }],
        group_by: 'ServiceName',
        limit: 100,
      }),
    ).toMatchInlineSnapshot(
      `"SELECT ServiceName AS ServiceName, count(*) AS rows FROM logs GROUP BY ServiceName LIMIT 100"`,
    );
  });

  test('a view-table select without a time column gets _ts added', () => {
    expect({
      'plain select': evaluationSQL({ from: 'logs', select: ['Body', 'ServiceName'] }),
      'time column authored': evaluationSQL({ from: 'logs', select: ['Timestamp', 'Body'] }),
      'star select': evaluationSQL({ from: 'logs', select: ['*'] }),
      'summarizing select': evaluationSQL({
        from: 'logs',
        select: [{ as: { errors: 'count()' } }],
        group_by: 'ServiceName',
      }),
      'structured source': evaluationSQL({ from: { from: 'otel_logs' }, select: ['Body'] }),
    }).toMatchInlineSnapshot(`
      {
        "plain select": "SELECT Body, ServiceName, _ts FROM logs",
        "star select": "SELECT * FROM logs",
        "structured source": "SELECT Body FROM (SELECT * FROM otel_logs)",
        "summarizing select": "SELECT ServiceName, count() AS errors FROM logs GROUP BY ServiceName",
        "time column authored": "SELECT Timestamp, Body FROM logs",
      }
    `);
  });

  test('classification lowers to a CASE select item, highest severity first', () => {
    expect(
      evaluationSQL({
        from: 'logs',
        select: ['SeverityLevel'],
        order_by: { by: { SeverityLevel: 'DESC' } },
        limit: 10,
        alert: { levels: { warning: 'SeverityLevel >= 13', critical: 'SeverityLevel >= 17' } },
      }),
    ).toMatchInlineSnapshot(
      `"SELECT SeverityLevel, _ts, CASE WHEN SeverityLevel >= 17 THEN 'critical' WHEN SeverityLevel >= 13 THEN 'warning' ELSE NULL END AS level FROM logs ORDER BY SeverityLevel DESC LIMIT 10"`,
    );
  });

  test('with no authored select, the CASE rides beside a star select', () => {
    expect(
      evaluationSQL({ from: 'logs', alert: { levels: { critical: 'SeverityLevel >= 17' } } }),
    ).toMatchInlineSnapshot(
      `"SELECT *, CASE WHEN SeverityLevel >= 17 THEN 'critical' ELSE NULL END AS level FROM logs"`,
    );
  });

  test('a query-expression or reusable expression source is the external table', () => {
    const query = { '@expr/query': { sql: 'SELECT 1 AS x' } } as const;
    const use = { '@expr/use': '@frames/relations.templates.json#/expr/span_events' } as const;
    const tables = (from: ResolvedDetectionExtract['from']) => {
      const detection = { from, emit: { log: {} } };
      return extractEvaluation(
        testInterning.cached,
        extractDetectionNode(testInterning.cached, detection),
        extractLimit(testInterning.cached, detection),
        testDialect,
        false,
      ).run.tables;
    };
    expect({ query: tables(query), use: tables(use) }).toEqual({
      query: [['__inline_from', query]],
      use: [['__inline_from', use]],
    });
  });
});
