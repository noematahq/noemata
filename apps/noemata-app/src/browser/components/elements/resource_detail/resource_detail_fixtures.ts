import { float64, timestamp, uint64, uint8, utf8 } from '@uwdata/flechette';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  ResourceCatalogDefinition,
  ResourceCatalogRow,
} from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type {
  AnalyzeConsumer,
  ResourceAnalysisRow,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { TIMERANGE_CONTEXT_KEY } from '@noemata/frames/shared/blocks/runtime/timerange_context.ts';
import { resourceAnalysisTable } from '@noemata/frames/shared/commands/resource_analysis_table.ts';
import { catalogTable, rowsTable } from '@noemata/frames/shared/catalog/catalog_kind.ts';
import { RESOURCE_CATALOG } from '@noemata/frames/shared/catalog/resource_catalog.ts';
import { contextDocument } from '@noemata/frames/shared/templates/template_registry.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { templatesDocumentKind } from '@noemata/frames/shared/templates/templates_document_kind.ts';
import manageTemplates from '@noemata/integrations/core/@core/manage.templates.json' with { type: 'json' };
import resourceTemplates from '@noemata/integrations/noemata/frames/resources/resource.templates.json' with { type: 'json' };

const RESOURCE_PATH = '@frames/@noemata/resources/resource.templates.json';
const MANAGE_PATH = '@frames/@core/manage.templates.json';

/** One row of `@core/manage.templates.json#/expr/stored_resources`. */
export interface StoredResourceRow {
  ResourceRef: string;
  Installed: number;
  StoredBytes: number;
  /** Rows of a rollup's tables; `null` for a stored column. */
  StoredRows: number | null;
}

/** One row of `@core/manage.templates.json#/expr/resource_reads`. */
export interface ResourceReadRow {
  ResourceRef: string;
  ReadCount: bigint;
  ReadRowCount: bigint;
  ReadByteCount: bigint;
  ReadServerMs: number;
  /** Epoch milliseconds of the last statement that read the resource. */
  LastReadAt: number;
}

/** One row of `@core/manage.templates.json#/expr/resource_plan_reads`. */
export interface ResourcePlanReadRow extends ResourceReadRow {
  Plan: string;
  FrameId: string;
  /** The workflow ref, or `''` for a page statement. */
  WorkflowRef: string;
}

/** The kind and table alias of `definition`, as the resource catalog lists them. */
function kindAndTable(
  definition: ResourceCatalogDefinition,
): Pick<Extract<ResourceCatalogRow, { Error: null }>, 'Kind' | 'Table'> {
  if ('column' in definition) {
    return { Kind: 'column', Table: definition.column.table };
  }
  if ('projection' in definition) {
    return { Kind: 'projection', Table: definition.projection.table };
  }
  if ('rollup' in definition) {
    return { Kind: 'rollup', Table: definition.rollup.from };
  }
  if ('table' in definition) {
    const { database, name } = definition.table;
    return { Kind: 'table', Table: database === undefined ? name : `${database}.${name}` };
  }
  return { Kind: 'inline_view', Table: definition.inline_view.name };
}

/** Returns a resource catalog row for `definition` in `path`, owned by `owner`. */
export function declaration(
  path: string,
  name: string,
  owner: string,
  definition: ResourceCatalogDefinition,
  change: 'added' | 'modified' | null = null,
): ResourceCatalogRow {
  const { Kind, Table } = kindAndTable(definition);
  return {
    Ref: `${path}#${name}`,
    Name: name,
    Path: path,
    FrameId: owner,
    Route: owner,
    OwnerFrameId: owner,
    Local: false,
    Enabled: definition.enabled,
    Change: change,
    Kind,
    Table,
    Binding: `${owner}#${Table}`,
    Async: false,
    Importers: [owner],
    Definition: definition,
    Error: null,
  };
}

/** An enabled, installed stored column. */
export const ENABLED_COLUMN = declaration(
  '@frames/@noemata/+/detections/acceleration.resources.json',
  'alert_level',
  '@noemata',
  {
    enabled: true,
    column: {
      table: 'otel_logs',
      expression: "LogAttributes['noemata.alert.level']",
      type: 'LowCardinality(String)',
      index: 'set',
    },
  },
);

/** A disabled stored column whose draft differs from the served revision. */
export const DISABLED_COLUMN = declaration(
  '@frames/@opentelemetry/services/acceleration.resources.json',
  'http_route',
  '@opentelemetry/services',
  { enabled: false, column: { table: 'otel_traces', expression: "SpanAttributes['http.route']" } },
  'modified',
);

/** An enabled, installed rollup. */
export const ENABLED_ROLLUP = declaration(
  '@frames/@opentelemetry/services/services.resources.json',
  'requests/5m',
  '@opentelemetry/services',
  {
    enabled: true,
    rollup: {
      from: 'otel_traces',
      dimensions: ['ServiceName', { as: { Route: "SpanAttributes['http.route']" } }],
      measures: ['RequestCount', { as: { P95: 'quantile(0.95)(Duration)' } }],
      where: 'IsEntrySpan',
      variants: {
        '5m': { grain: '5m', retention: '30d' },
        '1h': { grain: '1h', retention: '400d' },
      },
    },
  },
);

/** A disabled rollup that the draft adds. */
export const DISABLED_ROLLUP = declaration(
  '@frames/@opentelemetry/logs/logs.resources.json',
  'severity/5m',
  '@opentelemetry/logs',
  {
    enabled: false,
    rollup: {
      from: 'otel_logs',
      dimensions: ['ServiceName', 'SeverityText'],
      measures: ['Records'],
      variants: { '5m': { grain: '5m', retention: '30d' } },
    },
  },
  'added',
);

/** An enabled rollup that publication has not installed yet. */
export const PENDING_ROLLUP = declaration(
  '@frames/@noemata/server/acceleration.resources.json',
  'statements/1h',
  '@noemata/server',
  {
    enabled: true,
    rollup: {
      from: 'db_statements',
      dimensions: ['Plan'],
      measures: ['Statements'],
      variants: { '1h': { grain: '1h', retention: '400d' } },
    },
  },
);

/** An enabled projection, whose storage the database view does not measure. */
export const ENABLED_PROJECTION = declaration(
  '@frames/@opentelemetry/logs/logs.resources.json',
  'by_trace',
  '@opentelemetry/logs',
  { enabled: true, projection: { table: 'otel_logs', order_by: ['TraceId', 'Timestamp'] } },
);

/** What the deployment stores for the installed fixture declarations. */
const STORED_RESOURCES: StoredResourceRow[] = [
  { ResourceRef: ENABLED_COLUMN.Ref, Installed: 1, StoredBytes: 1_200_000_000, StoredRows: null },
  {
    ResourceRef: ENABLED_ROLLUP.Ref,
    Installed: 1,
    StoredBytes: 640_000_000,
    StoredRows: 2_300_000,
  },
];

/** Three hours before the test run, so relative times render as "about 3 hours ago". */
const LAST_READ_AT = Date.now() - 3 * 3_600_000;

/** The plans whose statements read the fixture's stored column. The installed rollup has no reads. */
const PLAN_READS: ResourcePlanReadRow[] = [
  {
    ResourceRef: ENABLED_COLUMN.Ref,
    Plan: 'd2039f9370cb9b4ece706d9dcecb1458',
    FrameId: '@noemata',
    WorkflowRef: '',
    ReadCount: 90n,
    ReadRowCount: 4_500_000n,
    ReadByteCount: 360_000_000n,
    ReadServerMs: 1_800,
    LastReadAt: LAST_READ_AT,
  },
  {
    ResourceRef: ENABLED_COLUMN.Ref,
    Plan: '5c1f0e3a9b7d4e2f8a6c0b1d3e5f7a9c',
    FrameId: '@noemata',
    WorkflowRef: '@frames/@noemata/detectors.workflows.json#workflow_failing',
    ReadCount: 30n,
    ReadRowCount: 9_000_000n,
    ReadByteCount: 720_000_000n,
    ReadServerMs: 5_400,
    LastReadAt: LAST_READ_AT - 60_000,
  },
];

/** {@link PLAN_READS} summed by resource. */
const RESOURCE_READS: ResourceReadRow[] = [
  {
    ResourceRef: ENABLED_COLUMN.Ref,
    ReadCount: 120n,
    ReadRowCount: 13_500_000n,
    ReadByteCount: 1_080_000_000n,
    ReadServerMs: 7_200,
    LastReadAt: LAST_READ_AT,
  },
];

const READ_COLUMNS = {
  ResourceRef: utf8(),
  ReadCount: uint64(),
  ReadRowCount: uint64(),
  ReadByteCount: uint64(),
  ReadServerMs: float64(),
  LastReadAt: timestamp(),
};

const PAGE: AnalyzeConsumer = { page: { frame_id: '@noemata' } };
const WORKFLOW: AnalyzeConsumer = {
  workflow: { ref: '@frames/@noemata/detectors.workflows.json#workflow_failing' },
};

/** Returns costs for `executions` runs at 1 MB read and 50 ms server time per run. */
function cost(executions: number) {
  return {
    executions,
    read_rows: executions * 10_000,
    read_bytes: executions * 1_000_000,
    server_ms: executions * 50,
  };
}

/** Builds an analysis row for `row` and its answered executions grouped by consumer. */
function analyzed(
  row: ResourceCatalogRow,
  answered: Array<{ plan: string; consumers: Array<[AnalyzeConsumer | null, number]> }>,
): ResourceAnalysisRow {
  const plans = answered.map(({ plan, consumers }) => {
    const costs = consumers.map(([consumer, executions]) => ({ consumer, ...cost(executions) }));
    const executions = costs.reduce((total, entry) => total + entry.executions, 0);
    return { plan, ...cost(executions), consumers: costs };
  });
  return {
    ref: row.Ref,
    kind: row.Kind === 'rollup' ? 'rollup' : 'column',
    enabled: row.Error === null && row.Enabled,
    source: 'file',
    answered: plans,
    answered_totals: cost(plans.reduce((total, entry) => total + entry.executions, 0)),
    skipped: [],
  };
}

/** A disabled rollup owned by another host, excluded from this host's resource pages. */
export const OTHER_HOST_ROLLUP = declaration(
  '@frames/@clickhouse/acceleration.resources.json',
  'by_query',
  '@clickhouse',
  {
    enabled: false,
    rollup: {
      from: 'queries',
      dimensions: ['QueryHash'],
      measures: ['QueryCount'],
      variants: { '1h': { grain: '1h' } },
    },
  },
);

/**
 * Fixture analysis where an enabled column and disabled rollup answer page
 * and workflow executions, and another host's rollup answers a page plan.
 */
export const ANALYSIS: ResourceAnalyzeResult = {
  declarations: [
    analyzed(ENABLED_COLUMN, [
      { plan: '5c1f0e3a9b7d4e2f8a6c0b1d3e5f7a9c', consumers: [[WORKFLOW, 30]] },
      { plan: 'd2039f9370cb9b4ece706d9dcecb1458', consumers: [[PAGE, 90]] },
    ]),
    analyzed(DISABLED_ROLLUP, [
      {
        plan: 'd2039f9370cb9b4ece706d9dcecb1458',
        consumers: [
          [PAGE, 90],
          [null, 10],
        ],
      },
    ]),
    analyzed(OTHER_HOST_ROLLUP, [
      { plan: 'd2039f9370cb9b4ece706d9dcecb1458', consumers: [[PAGE, 90]] },
    ]),
    analyzed(ENABLED_ROLLUP, []),
    analyzed(DISABLED_COLUMN, []),
    analyzed(PENDING_ROLLUP, []),
  ],
  consumers: [
    { consumer: PAGE, totals: cost(200), declarations: [] },
    { consumer: WORKFLOW, totals: cost(60), declarations: [] },
  ],
  not_analyzed: [],
  unbound_placeholder_plans: 0,
  levels_without_view_table: 0,
  totals: cost(400),
};

/** Builds the context documents for the resource and manage templates at their pack paths. */
export function resourceContextDocuments() {
  return [
    [RESOURCE_PATH, resourceTemplates],
    [MANAGE_PATH, manageTemplates],
  ].map(([path, templates]) => {
    const document = MergedDocument.fromText(templatesDocumentKind, JSON.stringify(templates), {
      path: path as string,
      cached: testInterning.cached,
    });
    return contextDocument(path as string, document.definition.templates, document);
  });
}

/**
 * Returns a resource-template block over `declared`, fixture storage and reads,
 * and {@link ANALYSIS}, with the last 24 hours in the shared `_timerange` slot.
 */
export function resourceBlock(template: 'list' | 'detail', declared: ResourceCatalogRow[]): Block {
  return {
    '@block/context': {
      extend: {
        declared: { '@expr/data_table': catalogTable(RESOURCE_CATALOG, declared) },
        stored: {
          '@expr/data_table': rowsTable(
            {
              ResourceRef: utf8(),
              Installed: uint8(),
              StoredBytes: float64(),
              StoredRows: float64(),
            },
            STORED_RESOURCES,
          ),
        },
        reads: { '@expr/data_table': rowsTable(READ_COLUMNS, RESOURCE_READS) },
        plan_reads: {
          '@expr/data_table': rowsTable(
            { ...READ_COLUMNS, Plan: utf8(), FrameId: utf8(), WorkflowRef: utf8() },
            PLAN_READS,
          ),
        },
        analysis: { '@expr/data_table': resourceAnalysisTable(ANALYSIS) },
        [TIMERANGE_CONTEXT_KEY]: {
          '@expr/state': {
            defaults: {
              '@expr/timerange': { from: { value: -24, unit: 'hours' }, label: 'Last 24 hours' },
            },
          },
        },
      },
      '@block/use': `${RESOURCE_PATH}#/block/${template}`,
    },
  };
}
