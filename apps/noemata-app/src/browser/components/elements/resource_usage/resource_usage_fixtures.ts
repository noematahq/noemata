import { float64, timestamp, utf8 } from '@uwdata/flechette';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import { contextDocument } from '@noemata/frames/shared/templates/template_registry.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { templatesDocumentKind } from '@noemata/frames/shared/templates/templates_document_kind.ts';
import { Table } from '@noemata/table/table.ts';
import usageTemplates from '@noemata/integrations/noemata/frames/resources/usage.templates.json' with { type: 'json' };
import manageTemplates from '@noemata/integrations/core/@core/manage.templates.json' with { type: 'json' };
import resourceTemplates from '@noemata/integrations/noemata/frames/resources/resource.templates.json' with { type: 'json' };
import type { ResourceCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type {
  AnalyzeConsumer,
  AnalyzeCost,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { catalogTable } from '@noemata/frames/shared/catalog/catalog_kind.ts';
import { RESOURCE_CATALOG } from '@noemata/frames/shared/catalog/resource_catalog.ts';
import { resourceAnalysisTable } from '@noemata/frames/shared/commands/resource_analysis_table.ts';
import { declaration } from '../resource_detail/resource_detail_fixtures.ts';

const USAGE_PATH = '@frames/@noemata/resources/usage.templates.json';
const MANAGE_PATH = '@frames/@core/manage.templates.json';
const RESOURCE_PATH = '@frames/@noemata/resources/resource.templates.json';

/** One row of `@core/manage.templates.json#/expr/plan_executions`. */
export interface ExecutionRow {
  plan: string;
  frame_id: string;
  workflow: string;
  statement: string | null;
  query_count: number;
  read_bytes: number;
  server_ms: number;
}

/** One row of the pages' `page_plans` query over `statement_costs`. */
interface PagePlanRow {
  Route: string;
  FrameId: string;
  Plan: string;
  PageId: string;
  QueryCount: number;
  ReadBytes: number;
  ServerMs: number;
  /** Sum of the queries' peak memory. */
  MemoryBytes: number;
  PeakMemory: number;
}

/** Bytes and server milliseconds of all queries in the fixture deployment. */
const TOTAL_READ_BYTES = 1_700_000_000_000;
const TOTAL_SERVER_MS = 84_000_000;

/** An execution group run by a page or a workflow. */
function run(
  consumer: ['page' | 'workflow', string],
  plan: string,
  statement: string,
  queries: number,
  readBytes: number,
  serverMs: number,
): ExecutionRow {
  return {
    plan,
    frame_id: consumer[0] === 'page' ? consumer[1] : '',
    workflow: consumer[0] === 'workflow' ? consumer[1] : '',
    statement,
    query_count: queries,
    read_bytes: readBytes,
    server_ms: serverMs,
  };
}

const LEVEL_TIMELINE =
  "SELECT toStartOfInterval(Timestamp, INTERVAL 5 minute) AS Bucket, LogAttributes['noemata.alert.level'] AS Level, count() AS Events\nFROM otel_logs\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY Bucket, Level";

/** Query executions by pages and workflows across the fixture deployment. */
export const EXECUTIONS: ExecutionRow[] = [
  run(
    ['page', '@noemata/+/detections'],
    'alerts/level-timeline',
    LEVEL_TIMELINE,
    820,
    140_000_000_000,
    5_200_000,
  ),
  run(
    ['page', '@noemata/+/detections'],
    'alerts/levels-by-rule',
    "SELECT LogAttributes['noemata.alert.rule'] AS Rule, LogAttributes['noemata.alert.level'] AS Level, count() AS Events\nFROM otel_logs\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY Rule, Level",
    300,
    50_000_000_000,
    1_900_000,
  ),
  run(
    ['page', '@noemata/+/detections/{Rule}'],
    'alerts/level-timeline',
    LEVEL_TIMELINE,
    600,
    98_000_000_000,
    3_600_000,
  ),
  run(
    ['workflow', '@noemata/detectors/alert_escalation'],
    'alerts/critical-count',
    "SELECT count() AS Critical\nFROM otel_logs\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64} AND LogAttributes['noemata.alert.level'] = 'critical'",
    120,
    22_000_000_000,
    800_000,
  ),
  run(
    ['page', '@opentelemetry/services/{ServiceName}/endpoints'],
    'services/endpoints',
    "SELECT SpanAttributes['http.route'] AS Route, count() AS Requests, quantile(0.95)(Duration) AS P95\nFROM otel_traces\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64} AND ServiceName = {service:String}\nGROUP BY Route",
    410,
    260_000_000_000,
    9_800_000,
  ),
  run(
    ['page', '@opentelemetry/overview'],
    'overview/slow-routes',
    "SELECT ServiceName, SpanAttributes['http.route'] AS Route, avg(Duration) AS AvgDuration\nFROM otel_traces\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY ServiceName, Route\nORDER BY AvgDuration DESC\nLIMIT 10",
    1_100,
    480_000_000_000,
    17_000_000,
  ),
  run(
    ['page', '@opentelemetry/services'],
    'services/request-rate',
    'SELECT ServiceName, toStartOfInterval(Timestamp, INTERVAL 5 minute) AS Bucket, count() AS Requests\nFROM otel_traces\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY ServiceName, Bucket',
    2_400,
    310_000_000_000,
    12_000_000,
  ),
  run(
    ['workflow', '@opentelemetry/detectors/error_rate'],
    'detectors/error-rate',
    "SELECT ServiceName, countIf(StatusCode = 'STATUS_CODE_ERROR') / count() AS ErrorRate\nFROM otel_traces\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY ServiceName",
    2_016,
    190_000_000_000,
    7_400_000,
  ),
  ...[
    'frontend',
    'checkout',
    'cart',
    'currency',
    'payment',
    'shipping',
    'email',
    'recommendation',
    'ad',
    'quote',
    'accounting',
  ].map((service, index) =>
    run(
      ['page', `@opentelemetry/services/${service}`],
      `services/${service}/requests`,
      `SELECT toStartOfInterval(Timestamp, INTERVAL 5 minute) AS Bucket, count() AS Requests\nFROM otel_traces\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64} AND ServiceName = '${service}'\nGROUP BY Bucket`,
      480 - index * 30,
      24_000_000_000 - index * 1_500_000_000,
      900_000 - index * 50_000,
    ),
  ),
  run(
    ['page', '@opentelemetry/logs'],
    'logs/severity-timeline',
    'SELECT toStartOfInterval(Timestamp, INTERVAL 5 minute) AS Bucket, SeverityText, count() AS Records\nFROM otel_logs\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64}\nGROUP BY Bucket, SeverityText',
    1_900,
    420_000_000_000,
    15_000_000,
  ),
  run(
    ['workflow', '@opentelemetry/detectors/error_logs'],
    'detectors/error-logs',
    "SELECT ServiceName, count() AS Errors\nFROM otel_logs\nWHERE Timestamp >= {start:DateTime64} AND Timestamp < {end:DateTime64} AND SeverityText = 'ERROR'\nGROUP BY ServiceName",
    2_016,
    350_000_000_000,
    11_000_000,
  ),
];

/** A disabled rollup that would answer the alert timeline plan run by two detection pages. */
export const LEVELS_ROLLUP = declaration(
  '@frames/@noemata/+/detections/acceleration.resources.json',
  'levels/5m',
  '@noemata',
  {
    enabled: false,
    rollup: {
      from: 'otel_logs',
      dimensions: [{ as: { Level: "LogAttributes['noemata.alert.level']" } }],
      measures: ['Events'],
      variants: { '5m': { grain: '5m', retention: '30d' } },
    },
  },
);

/** An enabled stored column that answers the service endpoint and overview slow-route plans. */
export const ROUTE_COLUMN = declaration(
  '@frames/@opentelemetry/services/acceleration.resources.json',
  'http_route',
  '@opentelemetry/services',
  { enabled: true, column: { table: 'otel_traces', expression: "SpanAttributes['http.route']" } },
);

/** A disabled stored column that would answer the severity timeline and error log plans. */
export const SEVERITY_COLUMN = declaration(
  '@frames/@opentelemetry/logs/logs.resources.json',
  'severity',
  '@opentelemetry/logs',
  { enabled: false, column: { table: 'otel_logs', expression: 'SeverityText' } },
);

/** The plans each fixture declaration answers. */
const ANSWERED: Array<[ResourceCatalogRow, string[]]> = [
  [LEVELS_ROLLUP, ['alerts/level-timeline']],
  [ROUTE_COLUMN, ['services/endpoints', 'overview/slow-routes']],
  [SEVERITY_COLUMN, ['detectors/error-logs', 'logs/severity-timeline']],
];

function costOf(rows: readonly ExecutionRow[]): AnalyzeCost {
  return {
    executions: sum(rows, 'query_count'),
    read_rows: 0,
    read_bytes: sum(rows, 'read_bytes'),
    server_ms: sum(rows, 'server_ms'),
  };
}

function analyzeConsumerOf(row: ExecutionRow): AnalyzeConsumer {
  return row.workflow === ''
    ? { page: { frame_id: row.frame_id } }
    : { workflow: { ref: row.workflow } };
}

/** Builds a fixture analysis result for `executions` and the declarations in {@link ANSWERED}. */
export function analysisOf(executions: readonly ExecutionRow[]): ResourceAnalyzeResult {
  const byConsumer = new Map<string, ExecutionRow[]>();
  for (const execution of executions) {
    byConsumer.set(consumerOf(execution), [
      ...(byConsumer.get(consumerOf(execution)) ?? []),
      execution,
    ]);
  }
  return {
    declarations: ANSWERED.map(([row, plans]) => {
      const answered = plans.flatMap((plan) => {
        const rows = executions.filter((execution) => execution.plan === plan);
        return rows.length === 0
          ? []
          : [
              {
                plan,
                ...costOf(rows),
                consumers: rows.map((execution) => ({
                  consumer: analyzeConsumerOf(execution),
                  ...costOf([execution]),
                })),
              },
            ];
      });
      return {
        ref: row.Ref,
        kind: row.Kind === 'rollup' ? 'rollup' : 'column',
        enabled: row.Error === null && row.Enabled,
        source: 'file',
        answered,
        answered_totals: costOf(
          executions.filter((execution) => answered.some(({ plan }) => plan === execution.plan)),
        ),
        skipped: [],
      };
    }),
    consumers: [...byConsumer.values()].map((rows) => ({
      consumer: analyzeConsumerOf(rows[0]!),
      totals: costOf(rows),
      declarations: [],
    })),
    not_analyzed: [],
    unbound_placeholder_plans: 0,
    levels_without_view_table: 0,
    totals: costOf(executions),
  };
}

function sum(
  rows: readonly ExecutionRow[],
  field: 'query_count' | 'read_bytes' | 'server_ms',
): number {
  return rows.reduce((total, row) => total + row[field], 0);
}

function consumerOf(row: ExecutionRow): string {
  return row.workflow === '' ? row.frame_id : row.workflow;
}

/** A fixture query's peak memory: one byte for every 500 bytes it read on average. */
function peakMemoryOf(execution: ExecutionRow): number {
  return Math.round(execution.read_bytes / Math.max(execution.query_count, 1) / 500);
}

/** The route pattern of a fixture page instance. */
function routeOf(instance: string): string {
  return instance.replace(
    /^@opentelemetry\/services\/(?!\{)[^/]+$/,
    '@opentelemetry/services/{ServiceName}',
  );
}

/** The `page_plans` rows of the page executions in `executions`. */
function pagePlansOf(executions: readonly ExecutionRow[]): PagePlanRow[] {
  return executions
    .filter((execution) => execution.frame_id !== '')
    .map((execution) => {
      const route = routeOf(execution.frame_id);
      return {
        Route: route,
        FrameId: execution.frame_id,
        Plan: execution.plan,
        PageId: route,
        QueryCount: execution.query_count,
        ReadBytes: execution.read_bytes,
        ServerMs: execution.server_ms,
        MemoryBytes: execution.query_count * peakMemoryOf(execution),
        PeakMemory: peakMemoryOf(execution),
      };
    });
}

function typedTable<T extends object>(
  rows: readonly T[],
  types: Record<keyof T & string, ReturnType<typeof utf8> | ReturnType<typeof float64>>,
) {
  const names = Object.keys(types) as (keyof T & string)[];
  return Table.fromArrays(
    Object.fromEntries(names.map((name) => [name, rows.map((row) => row[name])])),
    { types },
  );
}

/**
 * Returns `CpuTime` by plan, or by route when the query filters routes. The
 * fixture assigns each execution half of its server time as CPU time.
 */
export function cpuLookupTable(sql: string, executions: readonly ExecutionRow[] = EXECUTIONS) {
  const key = /\bRoute\b/.test(sql) ? 'Route' : 'Plan';
  const cpu = new Map<string, number>();
  const rows =
    key === 'Route'
      ? pagePlansOf(executions).map(({ Route, ServerMs }) => [Route, ServerMs] as const)
      : executions.map(({ plan, server_ms }) => [plan, server_ms] as const);
  for (const [value, serverMs] of rows) {
    cpu.set(value, (cpu.get(value) ?? 0) + serverMs / 2);
  }
  return Table.fromArrays(
    { [key]: [...cpu.keys()], CpuTime: [...cpu.values()] },
    { types: { [key]: utf8(), CpuTime: float64() } },
  );
}

/** Builds the context documents for the usage, manage, and resource templates at their pack paths. */
export function usageContextDocuments() {
  return [
    [USAGE_PATH, usageTemplates],
    [MANAGE_PATH, manageTemplates],
    [RESOURCE_PATH, resourceTemplates],
  ].map(([path, templates]) => {
    const document = MergedDocument.fromText(templatesDocumentKind, JSON.stringify(templates), {
      path: path as string,
      cached: testInterning.cached,
    });
    return contextDocument(path as string, document.definition.templates, document);
  });
}

/** A block of the usage templates, or the manage templates' `workflow_resources` block. */
export type UsageBlock =
  'query_list' | 'query_detail' | 'page_list' | 'page_detail' | 'workflow_resources';

/**
 * Returns a usage-template block with `executions` bound as `executions` and
 * `page_plans`, and their totals as `cost`. The block uses a seven-day range
 * in the shared `_timerange` slot.
 */
export function usageBlock(
  block: UsageBlock,
  executions: readonly ExecutionRow[] = EXECUTIONS,
): Block {
  return {
    '@block/context': {
      extend: {
        executions: {
          '@expr/data_table': typedTable(executions, {
            plan: utf8(),
            frame_id: utf8(),
            workflow: utf8(),
            statement: utf8(),
            query_count: float64(),
            read_bytes: float64(),
            server_ms: float64(),
          }),
        },
        qd_series: {
          '@expr/data_table': Table.fromArrays(
            {
              _time_bucket: [0, 1, 2].map((day) => Date.UTC(2026, 9, 20 + day)),
              ReadBytes: [120_000_000_000, 160_000_000_000, 140_000_000_000],
            },
            { types: { _time_bucket: timestamp(), ReadBytes: float64() } },
          ),
        },
        cost: {
          '@expr/data_table': Table.fromArrays(
            {
              Runs: [sum(executions, 'query_count')],
              Read: [sum(executions, 'read_bytes')],
              ServerTime: [sum(executions, 'server_ms')],
              P50: [420],
              P95: [1_850],
              PeakMemory: [640_000_000],
              Consumers: [new Set(executions.map(consumerOf)).size],
              Instances: [new Set(executions.map((row) => row.frame_id)).size],
              Plans: [new Set(executions.map((row) => row.plan)).size],
            },
            {
              types: Object.fromEntries(
                [
                  'Runs',
                  'Read',
                  'ServerTime',
                  'P50',
                  'P95',
                  'PeakMemory',
                  'Consumers',
                  'Instances',
                  'Plans',
                ].map((name) => [name, float64()]),
              ),
            },
          ),
        },
        cost_totals: {
          '@expr/data_table': Table.fromArrays(
            { TotalRead: [TOTAL_READ_BYTES], TotalServerTime: [TOTAL_SERVER_MS] },
            { types: { TotalRead: float64(), TotalServerTime: float64() } },
          ),
        },
        page_plans: {
          '@expr/data_table': typedTable(pagePlansOf(executions), {
            Route: utf8(),
            FrameId: utf8(),
            Plan: utf8(),
            PageId: utf8(),
            QueryCount: float64(),
            ReadBytes: float64(),
            ServerMs: float64(),
            MemoryBytes: float64(),
            PeakMemory: float64(),
          }),
        },
        analysis: { '@expr/data_table': resourceAnalysisTable(analysisOf(executions)) },
        all_resources: {
          '@expr/data_table': catalogTable(
            RESOURCE_CATALOG,
            ANSWERED.map(([row]) => row),
          ),
        },
        answers: { '@expr/use': `${MANAGE_PATH}#/expr/analysis_answers` },
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/state': {
            defaults: {
              '@expr/timerange': { from: { value: -7, unit: 'days' }, label: 'Last 7 days' },
            },
          },
        },
      },
      '@block/use':
        block === 'workflow_resources'
          ? `${MANAGE_PATH}#/block/${block}`
          : `${USAGE_PATH}#/block/${block}`,
    },
  };
}
