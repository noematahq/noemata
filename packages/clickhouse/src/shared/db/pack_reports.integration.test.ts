import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

const reports = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../packages/integrations/opentelemetry/frames/reports.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: Record<string, { execute: { steps: Array<{ '@expr/query'?: { sql: string } }> } }>;
};
let client: ClickHouseClientLike;
const lifetime = new AbortController();
beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
});

const end = Date.parse('2026-09-09T12:00:00Z');
const fixture = `alerts AS (
  SELECT WorkflowRef, Instance, Level, Kind, DetectionKind, if(Kind = 'resolved', 'quiet', 'firing') AS State, fromUnixTimestamp64Milli(${end} + OffsetMs, 'UTC') AS Timestamp,
    toString(OffsetMs) AS EventId, fromUnixTimestamp64Milli(${end} - 14400000, 'UTC') AS FiredAt,
    Instance AS SubjectService, '' AS SubjectNamespace, '' AS SubjectHost, '' AS SubjectSession, '' AS SubjectUser
  FROM values('WorkflowRef String, Instance String, Level String, Kind String, OffsetMs Int64, DetectionKind String',
    ('@frames/@demo/rules#a', 'long', 'critical', 'fired', -7200000, 'threshold'),
    ('@frames/@demo/rules#a', 'recent', 'warning', 'fired', -14400000, 'threshold'),
    ('@frames/@demo/rules#a', 'recent', 'critical', 'escalated', -600000, 'threshold'),
    ('@frames/@demo/rules#a', 'resolved', 'critical', 'fired', -7200000, 'threshold'),
    ('@frames/@demo/rules#a', 'resolved', 'critical', 'resolved', -600000, 'threshold'),
    ('@frames/@demo/rules#a', 'warning', 'critical', 'fired', -7200000, 'threshold'),
    ('@frames/@demo/rules#a', 'warning', 'warning', 'de-escalated', -600000, 'threshold'),
    ('@frames/@demo/rules#b', 'long', 'critical', 'fired', -600000, 'threshold'),
    ('@frames/@demo/rules#c', 'info-level', 'info', 'fired', -600000, 'threshold'),
    ('@frames/@demo/rules#d', 'info-change', 'info', 'fired', -600000, 'value_change'),
    ('@frames/@demo/rules#e', 'warning-change', 'warning', 'fired', -600000, 'appears')
  )
)`;

async function report(
  name: string,
  at: number = end,
  source: string = fixture,
): Promise<Array<Record<string, unknown>>> {
  const sql = reports.workflows[name]!.execute.steps[0]!['@expr/query']!.sql;
  const response = await client.query({
    query: `WITH ${at} AS _time_end, ${source} ${sql}`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json();
}

it('reminds only instances continuously critical for over an hour', async () => {
  expect(await report('escalation_reminder')).toEqual([
    {
      Pack: '@demo',
      WorkflowRef: '@frames/@demo/rules#a',
      Instance: 'long',
      Started: '2026-09-09 10:00:00.000',
    },
  ]);
  expect(await report('escalation_reminder', end + 900000)).toEqual([]);
});

it('lists the latest warning or critical transition per threshold-style instance in open-alert digests', async () => {
  const rows = await report('open_alerts_digest');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.Pack).toBe('@demo');
  const items = String(rows[0]?.Items).split('\n');
  expect(items.map((line) => line.replace(/ since .*$/, '')).sort()).toEqual([
    'critical @frames/@demo/rules#a long',
    'critical @frames/@demo/rules#a recent',
    'critical @frames/@demo/rules#b long',
    'warning @frames/@demo/rules#a warning',
  ]);
});

it('summarizes advice and excludes recovery events even when recovery has no advice', async () => {
  const source = `frame_detections AS (
    SELECT WorkflowRef, Instance, Transition,
      map('noemata.recommendation.body', Advice) AS LogAttributes,
      fromUnixTimestamp64Milli(${end} + OffsetMs, 'UTC') AS Timestamp,
      toString(OffsetMs) AS EventId
    FROM values('WorkflowRef String, Instance String, Transition String, Advice String, OffsetMs Int64',
      ('@frames/@demo/rules#a', 'software', 'fired', 'Update software', -1000),
      ('@frames/@demo/rules#a', 'cpu-a', 'fired', 'Downsize', -1000),
      ('@frames/@demo/rules#a', 'cpu-b', 'fired', 'Downsize', -1000),
      ('@frames/@demo/rules#a', 'closed', 'fired', 'Resolved advice', -2000),
      ('@frames/@demo/rules#a', 'closed', 'resolved', '', -1000),
      ('@frames/@demo/rules#a', 'unadvised', '', '', -1000)
    )
  )`;
  const rows = await report('recommendations_digest', end, source);
  expect(
    rows.map((row) => ({ Pack: row.Pack, Items: String(row.Items).split('\n').sort() })),
  ).toEqual([{ Pack: '@demo', Items: ['Downsize: 2 instances', 'Update software: 1 instances'] }]);
});

it.each([
  { table: 'all_frame_detections', file: 'core/@core/views/detections.frame.json' },
  { table: 'extractions', file: 'opentelemetry/frames/views/extractions.frame.json' },
])('excludes custom event names from the $table table', async ({ table, file }) => {
  const frame = JSON.parse(
    readFileSync(new URL(`../../../../../packages/integrations/${file}`, import.meta.url), 'utf8'),
  ) as {
    view: {
      tables: Record<
        string,
        { table: { where: string } } | { parameterized_table: { table: { where: string } } }
      >;
    };
  };
  const entry = frame.view.tables[table]!;
  const { where } = 'table' in entry ? entry.table : entry.parameterized_table.table;
  const response = await client.query({
    query: `SELECT EventName FROM (SELECT EventName, map('noemata.detection.kind', 'extract') AS LogAttributes, 'noemata.workflows' AS ScopeName, '' AS FrameId, '' AS ObservedFrameId, [''] AS frames FROM values('EventName String', ('noemata.detection.extract'), ('custom.extract'))) WHERE ${where}`,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  expect(await response.json()).toEqual([{ EventName: 'noemata.detection.extract' }]);
});
