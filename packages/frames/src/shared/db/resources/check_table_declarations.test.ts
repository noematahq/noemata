import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { DocumentIssue } from '../../store/frame_store_errors.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../../testing/column_type.ts';
import { testProjectionItem } from '../../testing/projection_item.ts';
import { passThroughViewDialect } from '../../testing/test_view_dialect.ts';
import type { ResourceChecks } from './check_resources.ts';
import {
  declaredTableConflicts,
  tableDeclarationIssues,
  type HostedTableDeclarations,
} from './check_table_declarations.ts';
import type { ResolvedTableDeclaration } from './table_declaration.ts';

const CHECKS: ResourceChecks = {
  deployment: 'noemata',
  dialect: passThroughViewDialect(clickhouseDialect),
  supports: () => ({ ok: true }),
  projectionItem: testProjectionItem(clickhouseDialect),
  columnType: testColumnType,
  columnCodec: testColumnCodec,
  indexType: testIndexType,
};

const COLUMNS = {
  Timestamp: { type: 'DateTime64(9)' },
  ServiceName: { type: 'LowCardinality(String)' },
  Body: { type: 'String' },
};

function declaration(
  key: string,
  table: Partial<TableDeclaration>,
  enabled = true,
  retentionEvaluated = false,
): ResolvedTableDeclaration {
  return {
    key,
    pointer: `/resources/${key}/table`,
    name: table.name ?? key,
    enabled,
    table: { managed: false, columns: COLUMNS, ...table },
    retentionEvaluated,
  };
}

function lines(issues: readonly DocumentIssue[]): string[] {
  return issues.map(({ kind, pointer, message }) => `${kind} ${pointer}: ${message}`);
}

describe('tableDeclarationIssues', () => {
  it('accepts declarations whose keys read declared columns', () => {
    expect(
      tableDeclarationIssues(
        [
          declaration('otel_logs', {
            managed: true,
            columns: {
              ...COLUMNS,
              Day: { type: 'Date', default: 'toDate(Timestamp)', codec: 'Delta(2), ZSTD(1)' },
              'Events.Name': { type: 'Array(LowCardinality(String))', codec: 'ZSTD' },
              Version: { type: 'UInt64' },
              Deleted: { type: 'UInt8' },
              Attributes: { type: 'Map(LowCardinality(String), String)' },
            },
            engine: { replacing_merge_tree: { version: 'Version', is_deleted: 'Deleted' } },
            order_by: [
              'toStartOfFiveMinutes(Timestamp)',
              'ServiceName',
              "Attributes['k8s.pod.name']",
              'arrayExists(name -> name = ServiceName, `Events.Name`)',
            ],
            partition_by: '(toDate(Timestamp), ServiceName)',
            retention: { column: 'Timestamp', keep: '7d' },
            indexes: {
              idx_lower_body: {
                expression: 'lower(Body)',
                type: 'tokenbf_v1(32768, 3, 0)',
                granularity: 8,
              },
              idx_attr_key: { expression: 'mapKeys(Attributes)', type: 'bloom_filter(0.01)' },
              idx_version: { expression: 'Version', type: 'minmax' },
            },
            settings: { index_granularity: 8192, storage_policy: 'default' },
          }),
          declaration('reader', {}),
        ],
        testInterning.cached,
        CHECKS,
      ),
    ).toEqual([]);
  });

  it('reports each field a declaration lacks or that does not agree with its columns', () => {
    expect(
      lines(
        tableDeclarationIssues(
          [
            declaration('unmanageable', { managed: true }),
            declaration('dashed-key', {}),
            declaration('named', { name: 'named_table' }),
            declaration(
              'events',
              {
                columns: {
                  ...COLUMNS,
                  Day: { type: 'Date', default: 'toDate(Created)' },
                  Broken: { type: 'Map(String' },
                  Coded: { type: 'String CODEC(ZSTD(1))' },
                  Numeric: { type: '1' },
                  Wrapped: { type: 'String', codec: 'CODEC(ZSTD(1)) DEFAULT 1' },
                },
                engine: { replacing_merge_tree: { is_deleted: 'Deleted' } },
                order_by: [
                  'toStartOfHour(Timestamp)',
                  'TraceId',
                  'Timestamp, Body',
                  'Body AS Text',
                  'toDate(',
                  'logs.Timestamp',
                  '(SELECT max(Timestamp) FROM otel_logs)',
                ],
                partition_by: 'toDate(Started)',
                retention: { column: 'Expires', keep: '7d' },
                indexes: {
                  idx_trace: { expression: 'TraceId', type: 'bloom_filter(0.001) GRANULARITY 1' },
                  idx_two: { expression: 'Body, Timestamp', type: 'minmax, set(100)' },
                },
              },
              false,
            ),
            declaration('versioned', {
              engine: { replacing_merge_tree: { version: 'Version' } },
            }),
          ],
          testInterning.cached,
          CHECKS,
        ),
      ),
    ).toEqual([
      'resource_declaration /resources/unmanageable/table: Resource "unmanageable": a managed table requires `engine`.',
      'resource_declaration /resources/unmanageable/table: Resource "unmanageable": a managed table requires `order_by`.',
      'resource_declaration /resources/dashed-key/table: Resource "dashed-key": the key "dashed-key" is not a table name. Declare the table\'s `name`.',
      'resource_declaration /resources/events/table/engine/replacing_merge_tree/is_deleted: Resource "events": `is_deleted` requires `version`.',
      'resource_reference /resources/events/table/retention/column: Resource "events": `columns` does not declare "Expires".',
      'resource_reference /resources/events/table/engine/replacing_merge_tree/is_deleted: Resource "events": `columns` does not declare "Deleted".',
      'resource_expression /resources/events/table/columns/Broken/type: Resource "events": `Map(String` does not parse as a column type: expected ) at offset 10.',
      'resource_expression /resources/events/table/columns/Coded/type: Resource "events": `String CODEC(ZSTD(1))` does not parse as a column type: unexpected trailing input at offset 7.',
      'resource_expression /resources/events/table/columns/Numeric/type: Resource "events": `1` does not parse as a column type: expected a type name at offset 0.',
      'resource_expression /resources/events/table/columns/Wrapped/codec: Resource "events": `CODEC(ZSTD(1)) DEFAULT 1` does not parse as a codec list: unexpected trailing input at offset 15.',
      'resource_expression /resources/events/table/indexes/idx_trace/type: Resource "events": `bloom_filter(0.001) GRANULARITY 1` does not parse as an index type: unexpected trailing input at offset 20.',
      'resource_expression /resources/events/table/indexes/idx_two/type: Resource "events": `minmax, set(100)` does not parse as an index type: expected one index type, found 2.',
      'resource_reference /resources/events/table/order_by/1: Resource "events": `TraceId` reads "TraceId", which `columns` does not declare.',
      'resource_expression /resources/events/table/order_by/2: Resource "events": `Timestamp, Body` does not parse as one SQL expression: unexpected trailing input at offset 9.',
      'resource_expression /resources/events/table/order_by/3: Resource "events": `Body AS Text` does not parse as one SQL expression.',
      'resource_expression /resources/events/table/order_by/4: Resource "events": `toDate(` does not parse as one SQL expression: expected an expression at offset 7.',
      'resource_reference /resources/events/table/order_by/5: Resource "events": `logs.Timestamp` reads a qualified name, a subquery, `*`, or a named window. Write an expression over the names in `columns`.',
      'resource_reference /resources/events/table/order_by/6: Resource "events": `(SELECT max(Timestamp) FROM otel_logs)` reads a qualified name, a subquery, `*`, or a named window. Write an expression over the names in `columns`.',
      'resource_reference /resources/events/table/partition_by: Resource "events": `toDate(Started)` reads "Started", which `columns` does not declare.',
      'resource_reference /resources/events/table/columns/Day/default: Resource "events": `toDate(Created)` reads "Created", which `columns` does not declare.',
      'resource_reference /resources/events/table/indexes/idx_trace/expression: Resource "events": `TraceId` reads "TraceId", which `columns` does not declare.',
      'resource_expression /resources/events/table/indexes/idx_two/expression: Resource "events": `Body, Timestamp` does not parse as one SQL expression: unexpected trailing input at offset 4.',
      'resource_reference /resources/versioned/table/engine/replacing_merge_tree/version: Resource "versioned": `columns` does not declare "Version".',
    ]);
  });

  it('parses no expression, column type, codec, or index type without database checks', () => {
    expect(
      lines(
        tableDeclarationIssues(
          [
            declaration('events', {
              managed: true,
              columns: { Id: { type: 'Map(String', default: 'toDate(', codec: 'ZSTD(' } },
              order_by: ['Missing'],
              indexes: { idx: { expression: 'Missing', type: 'minmax(' } },
              retention: { column: 'Expires', keep: '7d' },
            }),
          ],
          testInterning.cached,
          null,
        ),
      ),
    ).toEqual([
      'resource_declaration /resources/events/table: Resource "events": a managed table requires `engine`.',
      'resource_reference /resources/events/table/retention/column: Resource "events": `columns` does not declare "Expires".',
    ]);
  });

  it('reports the column of an evaluated retention at the `retention` field', () => {
    const retention = { column: 'Expires', keep: '7d' };
    expect(
      lines(
        tableDeclarationIssues(
          [
            declaration('events', { retention }, true, true),
            declaration('kept', { retention: { column: 'Timestamp', keep: '7d' } }, true, true),
          ],
          testInterning.cached,
          CHECKS,
        ),
      ),
    ).toEqual([
      'resource_reference /resources/events/table/retention: Resource "events": `retention` evaluates to the column "Expires", which `columns` does not declare.',
    ]);
  });
});

function file(
  path: string,
  frame: string,
  tableDeclarations: ResolvedTableDeclaration[],
  inlineViews: HostedTableDeclarations['inlineViews'] = [],
): HostedTableDeclarations {
  return { path, frame, tableDeclarations, inlineViews };
}

function conflicts(files: readonly HostedTableDeclarations[]): Record<string, string[]> {
  return Object.fromEntries(
    [...declaredTableConflicts(files)].map(([path, issues]) => [path, lines(issues)]),
  );
}

describe('declaredTableConflicts', () => {
  const managed = { managed: true, engine: { merge_tree: {} }, order_by: ['Timestamp'] };

  it('accepts one managed declaration and declarations of a subset of its columns', () => {
    expect(
      conflicts([
        file('@frames/logs/tables.resources.json', 'logs', [declaration('otel_logs', managed)]),
        file('@frames/cost/tables.resources.json', 'cost', [
          declaration('otel_logs', { columns: { Body: COLUMNS.Body } }),
          // A disabled entry is compared with nothing.
          declaration('disabled', { ...managed, name: 'otel_logs' }, false),
        ]),
        // A declaration that names a database is another physical table.
        file('@frames/archive/tables.resources.json', 'archive', [
          declaration('otel_logs', { ...managed, database: 'archive' }),
        ]),
      ]),
    ).toEqual({});
  });

  it('reports duplicate names on a frame, duplicate managed declarations, and columns that differ from the managed declaration', () => {
    expect(
      conflicts([
        file(
          '@frames/logs/a.resources.json',
          'logs',
          [
            declaration('otel_logs', managed),
            declaration('query_log', {}),
            declaration('disabled', { name: 'otel_logs' }, false),
          ],
          [
            { key: 'query_log', name: 'query_log', enabled: true, query: { from: 'system.q' } },
            { key: 'otel_logs', name: 'otel_logs', enabled: false, query: { from: 'system.q' } },
          ],
        ),
        file('@frames/logs/b.resources.json', 'logs', [
          declaration('logs_again', { name: 'otel_logs', database: 'archive' }),
        ]),
        file('@frames/cost/tables.resources.json', 'cost', [
          declaration('otel_logs', {
            columns: {
              Body: COLUMNS.Body,
              ServiceName: { type: 'String' },
              SeverityText: { type: 'String' },
            },
          }),
          declaration('traces', { ...managed, name: 'otel_traces' }),
        ]),
        file('@frames/traces/tables.resources.json', 'traces', [
          declaration('otel_traces', managed),
        ]),
        // With two managed declarations, the columns of this one are compared with neither.
        file('@frames/spans/tables.resources.json', 'spans', [
          declaration('otel_traces', { columns: { Id: { type: 'UInt64' } } }),
        ]),
      ]),
    ).toEqual({
      '@frames/cost/tables.resources.json': [
        'resource_declaration /resources/otel_logs/table/columns/ServiceName/type: Resource "otel_logs": column "ServiceName" has the type `String`, and @frames/logs/a.resources.json#otel_logs, which manages otel_logs, declares `LowCardinality(String)`.',
        'resource_declaration /resources/otel_logs/table/columns/SeverityText: Resource "otel_logs": @frames/logs/a.resources.json#otel_logs, which manages otel_logs, declares no column "SeverityText".',
        'resource_duplicate /resources/traces/table/managed: Resource "traces": @frames/traces/tables.resources.json#otel_traces also manages otel_traces. Set `managed: false` on every declaration of the table but one.',
      ],
      '@frames/logs/a.resources.json': [
        'resource_duplicate /resources/otel_logs/table: Resource "otel_logs": @frames/logs/b.resources.json#logs_again also declares a table named "otel_logs" on frame "logs".',
        'resource_duplicate /resources/query_log/table: Resource "query_log": the inline view @frames/logs/a.resources.json#query_log on frame "logs" is also named "query_log". Rename the inline view, or disable one of the entries.',
      ],
      '@frames/logs/b.resources.json': [
        'resource_duplicate /resources/logs_again/table/name: Resource "logs_again": @frames/logs/a.resources.json#otel_logs also declares a table named "otel_logs" on frame "logs".',
      ],
      '@frames/traces/tables.resources.json': [
        'resource_duplicate /resources/otel_traces/table/managed: Resource "otel_traces": @frames/cost/tables.resources.json#traces also manages otel_traces. Set `managed: false` on every declaration of the table but one.',
      ],
    });
  });
});
