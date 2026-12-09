import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import type { ResourceTable } from '@noemata/frames/shared/db/resources/resolve_resource_table.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { UnsupportedResourceError } from '@noemata/frames/shared/db/resources/resource_errors.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
  type ResourceOwner,
} from '@noemata/db/resources/installed_resources.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import type { TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import { parameterizedRelationOf } from '../testing/clickhouse_view_fixtures.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../testing/clickhouse_test_view_dialect.ts';
import { resourceComment } from './resources/resource_comment.ts';
import {
  summarizeStep,
  type ResourceAction,
  type ResourceChange,
} from './resources/resource_steps.ts';
import { ledgerResourceFields, type LedgerResourceBase } from './resources/resource_ledger.ts';
import { clickhouseColumnType } from './clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from './clickhouse_table_syntax.ts';
import {
  clickhouseResourceNames,
  clickhouseResourceSupport,
  droppableAccelerators,
  storedColumnType,
  untypedStoredColumns,
  planClickHouseResourceRemoval,
  type Accelerator,
  planClickHouseResources,
  projectionItem,
} from './clickhouse_resource_plan.ts';
import { clickhouseRollupShapes, derivedRollupShape } from './rollup/rollup_plan.ts';
import { leafName } from './rollup/stable_views.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const FILE = '@frames/acceleration/otel.resources.json';
/** The frame hosting the fixture resources file. */
const HOST = '@opentelemetry/views/logs';
/** The planning instant: 2026-01-01T00:00:10Z. */
const NOW = Date.UTC(2026, 0, 1, 0, 0, 10);
const POD_NAME = "ResourceAttributes['k8s.pod.name']";

function declared(key: string, resource: DeclaredResource['resource']): DeclaredResource {
  return {
    name: `${FILE}#${key}`,
    table: `${HOST}#logs`,
    async: false,
    frameId: HOST,
    resource,
  };
}

/** A stored column without an index. */
const POD_COLUMN: DeclaredResource[] = [declared('pod_name', { column: { expression: POD_NAME } })];

/** One resource of each kind the ClickHouse plan installs. */
const DECLARED: DeclaredResource[] = [
  declared('pod_name', { column: { expression: POD_NAME, index: 'bloom_filter' } }),
  declared('by_pod', { projection: { order_by: [POD_NAME, 'Timestamp'] } }),
];

/** Builds resource tables for bindings with no placeholder values, each keyed `<frame>#<alias>`. */
function resourceTables(
  bindings: ReadonlyMap<string, TableFixture>,
): ReadonlyMap<string, ResourceTable> {
  return new Map(
    [...bindings].map(([ref, binding]) => [
      ref,
      resourceTableOf(
        binding.table,
        parameterizedRelationOf(ref.slice(ref.indexOf('#') + 1), binding),
      ),
    ]),
  );
}

/**
 * Creates plan context for `declared` and `tables`, where each object of
 * `installed` the ledger records carries its owner as its comment.
 */
/** The fixture's `logs` view table, which the column declarations target. */
const LOGS_TABLES: ReadonlyMap<string, ResourceTable> = resourceTables(
  new Map([[`${HOST}#logs`, { table: 'otel_logs', scalars: new Map() }]]),
);

function contextOf(
  declared: readonly DeclaredResource[],
  tables: ReadonlyMap<string, ResourceTable> = LOGS_TABLES,
  stableViews: ReadonlyMap<string, string> = new Map(),
  installed: InstalledResources = NO_INSTALLED_RESOURCES,
) {
  return {
    tables,
    declarations: new Map(declared.map((declaration) => [declaration.name, declaration])),
    nowMs: NOW,
    deployment: 'default',
    database: 'default',
    stableViews,
    targetComments: new Map(
      installed.rollups.map(({ table, owner }) => [table, resourceComment(owner)]),
    ),
    columnComments: new Map(
      [...installed.columns.values()].flatMap(({ name, owner }) =>
        owner === null ? [] : [[name, resourceComment(owner)] as const],
      ),
    ),
  };
}

/**
 * `declared` with the type the installer infers for each stored column that
 * declares none, for string expressions such as the fixtures' (see
 * `ClickHouseResourceInstaller.plan`).
 */
function typed(
  declared: readonly DeclaredResource[],
  tables: ReadonlyMap<string, ResourceTable> = LOGS_TABLES,
): DeclaredResource[] {
  const untyped = new Map(
    untypedStoredColumns(declared, contextOf(declared, tables)).map(({ declaration, stored }) => [
      declaration.name,
      clickhouseDialect.render(stored).sql,
    ]),
  );
  return declared.map((declaration) => {
    const stored = untyped.get(declaration.name);
    return stored !== undefined && 'column' in declaration.resource
      ? {
          ...declaration,
          resource: {
            column: { ...declaration.resource.column, type: storedColumnType(stored, 'String') },
          },
        }
      : declaration;
  });
}

function plan(
  table: string,
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
  tables: ReadonlyMap<string, ResourceTable> = LOGS_TABLES,
) {
  const list = typed(declared, tables);
  return planClickHouseResources(
    table,
    list,
    installed,
    contextOf(list, tables, new Map(), installed),
  ).steps;
}

/** Example cutover, 30 seconds after {@link NOW}. */
const CUTOVER = NOW + 30_000;

/** Serializes plan steps with their SQL and descriptions for snapshots. */
function serializeSteps(steps: readonly ResourceAction[]): string[] {
  return steps.map((step) => {
    if ('backfill' in step) {
      const { backfill } = step;
      const fromMs = CUTOVER - backfill.chunkMs;
      return [
        `backfill: ${backfill.description}`,
        `  below the filled range of: ${backfill.object}`,
        `  chunks: ${backfill.chunks.sql({ toMs: CUTOVER, nowMs: NOW })}`,
        `  chunk: ${backfill.chunk.sql({ fromMs, toMs: CUTOVER })}`,
        `  progress: ${JSON.stringify(backfill.progress({ fromMs, complete: true }))}`,
      ].join('\n');
    }
    if ('cutover' in step) {
      const { cutover } = step;
      return [
        `cutover: ${cutover.description}`,
        `  lead ${cutover.leadMs} ms, aligned to ${cutover.alignMs} ms`,
        `  probe: ${cutover.probe?.sql ?? '-'}`,
        `  create: ${cutover.create.sql(CUTOVER)}`,
        `  discard: ${cutover.discard.view.sql}`,
        `  discard: ${cutover.discard.drain.description}`,
        ...cutover.discard.target.map((statement) => `  discard: ${statement.sql}`),
        `  record: ${JSON.stringify(cutover.record(CUTOVER))}`,
      ].join('\n');
    }
    const { kind, description } = summarizeStep(step);
    if ('ledger' in step || 'drain' in step) {
      return `${kind}: ${description}`;
    }
    const { sql } =
      'metadata' in step ? step.metadata : 'mutation' in step ? step.mutation : step.swap;
    return `${kind}: ${sql}\n  ${description}`;
  });
}

function installedColumn(
  name: string,
  expression: string,
  type: string,
  exact = true,
  owner: ResourceOwner | null = null,
  materialized = true,
) {
  const node = clickhouseDialect.parseExpressionOrThrow(q.uncached, expression);
  return [
    definitionKey(node, clickhouseDialect),
    {
      name,
      expression: node,
      type,
      exact,
      substitutable: true,
      scoped: null,
      retired: false,
      // An owner without a recorded expression records the catalog's.
      owner: owner === null ? null : { expression: node, ...owner },
      materialized,
    },
  ] as const;
}

/**
 * Applies `ADD` statements from `steps` to build installed table resources,
 * each owned by the declaration its ledger step records and materialized.
 */
function installedAfter(steps: readonly ResourceAction[]): InstalledResources {
  const sql = steps.flatMap((step) => ('metadata' in step ? [step.metadata.sql] : []));
  const owners = new Map(
    steps.flatMap((step) =>
      'ledger' in step
        ? step.ledger.changes.flatMap((change) =>
            'record' in change ? [ownerEntry(ledgerResourceFields(change.record))] : [],
          )
        : [],
    ),
  );
  const ownerOf = (name: string) => owners.get(name) ?? null;
  const added = (object: string) =>
    sql.flatMap((statement) => {
      const match = new RegExp(`ADD ${object} IF NOT EXISTS (\\S+) (.*)$`).exec(statement);
      return match === null ? [] : [{ name: match[1]!, rest: match[2]! }];
    });
  return {
    ...NO_INSTALLED_RESOURCES,
    columns: new Map(
      added('COLUMN').map(({ name, rest }) =>
        installedColumn(
          name,
          /MATERIALIZED (.*) CODEC/.exec(rest)![1]!,
          'LowCardinality(String)',
          true,
          ownerOf(name),
        ),
      ),
    ),
    indexes: added('INDEX').map(({ name, rest }) => ({
      name,
      expression: clickhouseDialect.parseExpressionOrThrow(q.uncached, rest.split(' TYPE ')[0]!),
      type: /TYPE (\S+)/.exec(rest)![1]!,
      owner: ownerOf(name),
      materialized: true,
    })),
    projections: added('PROJECTION').map(({ name }) => ({
      name,
      columns: 'all',
      orderBy: [],
      owner: ownerOf(name),
      materialized: true,
    })),
  };
}

describe('planClickHouseResources', () => {
  it('adds a column, an index and a projection, then materializes them, on an empty table', () => {
    expect(serializeSteps(plan('otel_logs', DECLARED, NO_INSTALLED_RESOURCES)))
      .toMatchInlineSnapshot(`
        [
          "ledger: Record the column __nm_231ccdcf as installed in the ledger of otel_logs",
          "metadata: ALTER TABLE otel_logs ADD COLUMN IF NOT EXISTS __nm_231ccdcf LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name'] CODEC(ZSTD(1))
          Adds the column __nm_231ccdcf to otel_logs, storing \`ResourceAttributes['k8s.pod.name']\` for resource "@frames/acceleration/otel.resources.json#pod_name".",
          "ledger: Record the index __nm_50b3a661 as installed in the ledger of otel_logs",
          "metadata: ALTER TABLE otel_logs ADD INDEX IF NOT EXISTS __nm_50b3a661 __nm_231ccdcf TYPE bloom_filter(0.01) GRANULARITY 1
          Adds the bloom_filter index __nm_50b3a661 on __nm_231ccdcf to otel_logs for resource "@frames/acceleration/otel.resources.json#pod_name".",
          "ledger: Record the projection __nm_a9588e49 as installed in the ledger of otel_logs",
          "metadata: ALTER TABLE otel_logs ADD PROJECTION IF NOT EXISTS __nm_a9588e49 (SELECT *, __nm_231ccdcf ORDER BY (__nm_231ccdcf, Timestamp))
          Adds the projection __nm_a9588e49 to otel_logs, sorted by __nm_231ccdcf, Timestamp, for resource "@frames/acceleration/otel.resources.json#by_pod".",
          "metadata: ALTER TABLE otel_logs COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod_name","frame_id":"@opentelemetry/views/logs"}}'
          Records resource "@frames/acceleration/otel.resources.json#pod_name" as the owner of the column __nm_231ccdcf on otel_logs.",
          "mutation: ALTER TABLE otel_logs MATERIALIZE COLUMN __nm_231ccdcf
          Writes the column __nm_231ccdcf into the existing parts of otel_logs.",
          "ledger: Record the materialization of __nm_231ccdcf in the ledger of otel_logs",
          "mutation: ALTER TABLE otel_logs MATERIALIZE INDEX __nm_50b3a661
          Builds the index __nm_50b3a661 for the existing parts of otel_logs.",
          "ledger: Record the materialization of __nm_50b3a661 in the ledger of otel_logs",
          "mutation: ALTER TABLE otel_logs MATERIALIZE PROJECTION __nm_a9588e49
          Builds the projection __nm_a9588e49 for the existing parts of otel_logs.",
          "ledger: Record the materialization of __nm_a9588e49 in the ledger of otel_logs",
        ]
      `);
  });

  it('adds its own column beside one whose type converts the same expression', () => {
    const installed: InstalledResources = {
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([installedColumn('pod_number', POD_NAME, 'UInt64', false)]),
    };
    expect(
      plan('otel_logs', DECLARED, installed)
        .flatMap((step) => ('metadata' in step ? [step.metadata.sql] : []))
        .filter((sql) => sql.includes('ADD COLUMN')),
    ).toEqual([
      "ALTER TABLE otel_logs ADD COLUMN IF NOT EXISTS __nm_231ccdcf LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name'] CODEC(ZSTD(1))",
    ]);
  });

  it("uses the exporter's column for a declared column that stores the same expression", () => {
    const installed: InstalledResources = {
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([
        installedColumn(
          '__otel_materialized_k8s.pod.name',
          `arrayElement(ResourceAttributes, 'k8s.pod.name')`,
          'LowCardinality(String)',
        ),
      ]),
    };
    expect(serializeSteps(plan('otel_logs', DECLARED, installed))).toMatchInlineSnapshot(`
      [
        "ledger: Record the index __nm_2e18c364 as installed in the ledger of otel_logs",
        "metadata: ALTER TABLE otel_logs ADD INDEX IF NOT EXISTS __nm_2e18c364 \`__otel_materialized_k8s.pod.name\` TYPE bloom_filter(0.01) GRANULARITY 1
        Adds the bloom_filter index __nm_2e18c364 on \`__otel_materialized_k8s.pod.name\` to otel_logs for resource "@frames/acceleration/otel.resources.json#pod_name".",
        "ledger: Record the projection __nm_b87bcffc as installed in the ledger of otel_logs",
        "metadata: ALTER TABLE otel_logs ADD PROJECTION IF NOT EXISTS __nm_b87bcffc (SELECT *, \`__otel_materialized_k8s.pod.name\` ORDER BY (\`__otel_materialized_k8s.pod.name\`, Timestamp))
        Adds the projection __nm_b87bcffc to otel_logs, sorted by __otel_materialized_k8s.pod.name, Timestamp, for resource "@frames/acceleration/otel.resources.json#by_pod".",
        "mutation: ALTER TABLE otel_logs MATERIALIZE INDEX __nm_2e18c364
        Builds the index __nm_2e18c364 for the existing parts of otel_logs.",
        "ledger: Record the materialization of __nm_2e18c364 in the ledger of otel_logs",
        "mutation: ALTER TABLE otel_logs MATERIALIZE PROJECTION __nm_b87bcffc
        Builds the projection __nm_b87bcffc for the existing parts of otel_logs.",
        "ledger: Record the materialization of __nm_b87bcffc in the ledger of otel_logs",
      ]
    `);
  });

  it('plans nothing for a table that has everything', () => {
    const installed = installedAfter(plan('otel_logs', DECLARED, NO_INSTALLED_RESOURCES));
    expect(plan('otel_logs', DECLARED, installed)).toEqual([]);
  });

  it('materializes a recorded column with an unfinished mutation', () => {
    const pod = POD_COLUMN;
    const installed = (materialized: boolean): InstalledResources => ({
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([
        installedColumn(
          '__nm_231ccdcf',
          POD_NAME,
          'LowCardinality(String)',
          true,
          { declaration: `${FILE}#pod_name`, frame_id: HOST },
          materialized,
        ),
      ]),
    });
    expect({
      unfinished: serializeSteps(plan('otel_logs', pod, installed(false))),
      finished: serializeSteps(plan('otel_logs', pod, installed(true))),
    }).toMatchInlineSnapshot(`
      {
        "finished": [],
        "unfinished": [
          "mutation: ALTER TABLE otel_logs MATERIALIZE COLUMN __nm_231ccdcf
        Writes the column __nm_231ccdcf into the existing parts of otel_logs.",
          "ledger: Record the materialization of __nm_231ccdcf in the ledger of otel_logs",
        ],
      }
    `);
  });

  it('reuses a column when ClickHouse normalizes its expression spelling', () => {
    const peer = [
      declared('peer', {
        column: {
          expression: "nullif(SpanAttributes['peer.service'], '')",
          type: 'Nullable(String)',
        },
      }),
    ];
    const [column] = installedAfter(
      plan('otel_traces', peer, NO_INSTALLED_RESOURCES),
    ).columns.values();
    const installed: InstalledResources = {
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([
        installedColumn(
          column!.name,
          "nullIf(SpanAttributes['peer.service'], '')",
          'Nullable(String)',
          true,
          column!.owner,
        ),
      ]),
    };
    expect(plan('otel_traces', peer, installed)).toEqual([]);
  });

  it('records the frame that now hosts the declarations of installed objects, and comments the column', () => {
    const installed = installedAfter(plan('otel_logs', DECLARED, NO_INSTALLED_RESOURCES));
    const hosted = DECLARED.map((declaration) => ({
      ...declaration,
      frameId: 'services/checkout',
    }));
    expect(serializeSteps(plan('otel_logs', hosted, installed))).toMatchInlineSnapshot(`
      [
        "ledger: Record @frames/acceleration/otel.resources.json#pod_name of frame services/checkout as the declaration of __nm_231ccdcf in the ledger of otel_logs",
        "ledger: Record @frames/acceleration/otel.resources.json#pod_name of frame services/checkout as the declaration of __nm_50b3a661 in the ledger of otel_logs",
        "ledger: Record @frames/acceleration/otel.resources.json#by_pod of frame services/checkout as the declaration of __nm_a9588e49 in the ledger of otel_logs",
        "metadata: ALTER TABLE otel_logs COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod_name","frame_id":"services/checkout"}}'
        Records resource "@frames/acceleration/otel.resources.json#pod_name" as the owner of the column __nm_231ccdcf on otel_logs.",
      ]
    `);
  });

  it('comments a recorded column whose comment differs, and leaves a column the ledger does not record', () => {
    const [key, column] = installedColumn(
      '__nm_231ccdcf',
      POD_NAME,
      'LowCardinality(String)',
      true,
      { declaration: `${FILE}#pod_name`, frame_id: HOST },
    );
    const recorded: InstalledResources = {
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([[key, column]]),
    };
    const unrecorded: InstalledResources = {
      ...NO_INSTALLED_RESOURCES,
      columns: new Map([[key, { ...column, owner: null }]]),
    };
    const pod = typed(POD_COLUMN);
    const comments = (installed: InstalledResources, comment: string | undefined) =>
      planClickHouseResources('otel_logs', pod, installed, {
        ...contextOf(pod),
        columnComments: new Map(comment === undefined ? [] : [[column.name, comment]]),
      }).steps.flatMap((step) => ('metadata' in step ? [step.metadata.sql] : []));
    expect({
      uncommented: comments(recorded, undefined),
      current: comments(recorded, resourceComment(column.owner!)),
      unrecorded: comments(unrecorded, undefined),
    }).toMatchInlineSnapshot(`
      {
        "current": [],
        "uncommented": [
          "ALTER TABLE otel_logs COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod_name","frame_id":"@opentelemetry/views/logs"}}'",
        ],
        "unrecorded": [],
      }
    `);
  });

  it('shares one column between declarations of one expression, and quotes a database-qualified table', () => {
    expect(
      serializeSteps(
        plan(
          'otel.otel_logs',
          [
            declared('pod', { column: { expression: POD_NAME } }),
            declared('pod_again', {
              column: { expression: "arrayElement(ResourceAttributes, 'k8s.pod.name')" },
            }),
            declared('hour', {
              column: { expression: "toStartOfHour(Timestamp, 'UTC')", type: 'DateTime' },
            }),
            declared('by_hour', {
              projection: {
                order_by: ["toStartOfHour(Timestamp, 'UTC')"],
                columns: ['Body', "arrayElement(ResourceAttributes, 'k8s.pod.name')"],
              },
            }),
            declared('body_text', { column: { expression: 'Body', index: 'text' } }),
          ],
          NO_INSTALLED_RESOURCES,
        ),
      ),
    ).toMatchInlineSnapshot(`
      [
        "ledger: Record the column __nm_231ccdcf as installed in the ledger of otel.otel_logs",
        "metadata: ALTER TABLE otel.otel_logs ADD COLUMN IF NOT EXISTS __nm_231ccdcf LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name'] CODEC(ZSTD(1))
        Adds the column __nm_231ccdcf to otel.otel_logs, storing \`ResourceAttributes['k8s.pod.name']\` for resource "@frames/acceleration/otel.resources.json#pod".",
        "ledger: Record the column __nm_90a35d61 as installed in the ledger of otel.otel_logs",
        "metadata: ALTER TABLE otel.otel_logs ADD COLUMN IF NOT EXISTS __nm_90a35d61 DateTime MATERIALIZED toStartOfHour(Timestamp, 'UTC') CODEC(ZSTD(1))
        Adds the column __nm_90a35d61 to otel.otel_logs, storing \`toStartOfHour(Timestamp, 'UTC')\` for resource "@frames/acceleration/otel.resources.json#hour".",
        "ledger: Record the index __nm_35aafc63 as installed in the ledger of otel.otel_logs",
        "metadata: ALTER TABLE otel.otel_logs ADD INDEX IF NOT EXISTS __nm_35aafc63 Body TYPE text(tokenizer = 'splitByNonAlpha')
        Adds the text index __nm_35aafc63 on Body to otel.otel_logs for resource "@frames/acceleration/otel.resources.json#body_text".",
        "ledger: Record the projection __nm_0c572faa as installed in the ledger of otel.otel_logs",
        "metadata: ALTER TABLE otel.otel_logs ADD PROJECTION IF NOT EXISTS __nm_0c572faa (SELECT Body, __nm_231ccdcf, __nm_90a35d61 ORDER BY (__nm_90a35d61))
        Adds the projection __nm_0c572faa to otel.otel_logs, sorted by __nm_90a35d61, for resource "@frames/acceleration/otel.resources.json#by_hour".",
        "metadata: ALTER TABLE otel.otel_logs COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod","frame_id":"@opentelemetry/views/logs"}}'
        Records resource "@frames/acceleration/otel.resources.json#pod" as the owner of the column __nm_231ccdcf on otel.otel_logs.",
        "metadata: ALTER TABLE otel.otel_logs COMMENT COLUMN __nm_90a35d61 '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#hour","frame_id":"@opentelemetry/views/logs"}}'
        Records resource "@frames/acceleration/otel.resources.json#hour" as the owner of the column __nm_90a35d61 on otel.otel_logs.",
        "mutation: ALTER TABLE otel.otel_logs MATERIALIZE COLUMN __nm_231ccdcf
        Writes the column __nm_231ccdcf into the existing parts of otel.otel_logs.",
        "ledger: Record the materialization of __nm_231ccdcf in the ledger of otel.otel_logs",
        "mutation: ALTER TABLE otel.otel_logs MATERIALIZE COLUMN __nm_90a35d61
        Writes the column __nm_90a35d61 into the existing parts of otel.otel_logs.",
        "ledger: Record the materialization of __nm_90a35d61 in the ledger of otel.otel_logs",
        "mutation: ALTER TABLE otel.otel_logs MATERIALIZE INDEX __nm_35aafc63
        Builds the index __nm_35aafc63 for the existing parts of otel.otel_logs.",
        "ledger: Record the materialization of __nm_35aafc63 in the ledger of otel.otel_logs",
        "mutation: ALTER TABLE otel.otel_logs MATERIALIZE PROJECTION __nm_0c572faa
        Builds the projection __nm_0c572faa for the existing parts of otel.otel_logs.",
        "ledger: Record the materialization of __nm_0c572faa in the ledger of otel.otel_logs",
      ]
    `);
  });

  it('orders a projection by the stored column for a scalar expression', () => {
    const tables = resourceTables(
      new Map([
        [
          `${HOST}#logs`,
          {
            table: 'otel_logs',
            scalars: new Map([
              ['Pod', { title: 'Pod', expression: POD_NAME }],
              ['Service', { title: 'Service', expression: 'ServiceName' }],
            ]),
          },
        ],
      ]),
    );
    const projection: DeclaredResource = {
      ...declared('by_pod', { projection: { order_by: ['Pod', 'Service', 'Timestamp'] } }),
      name: '@frames/other.resources.json#by_pod',
    };
    expect(
      serializeSteps(plan('otel_logs', [...POD_COLUMN, projection], NO_INSTALLED_RESOURCES, tables))
        .filter((step) => step.includes('ADD PROJECTION'))
        .map((step) => step.split('\n')[0]),
    ).toEqual([
      'metadata: ALTER TABLE otel_logs ADD PROJECTION IF NOT EXISTS __nm_2f41a516 (SELECT *, __nm_231ccdcf ORDER BY (__nm_231ccdcf, ServiceName, Timestamp))',
    ]);
  });

  it('stores the expression of a row scalar a column names, shared with the expression written out', () => {
    const tables = resourceTables(
      new Map([
        [
          `${HOST}#logs`,
          {
            table: 'otel_logs',
            scalars: new Map([
              ['IsError', { title: 'IsError', expression: "SeverityText = 'ERROR'" }],
              ['Body', { title: 'Body', expression: 'Body' }],
            ]),
          },
        ],
      ]),
    );
    expect(
      serializeSteps(
        plan(
          'otel_logs',
          [
            declared('is_error', { column: { expression: 'IsError' } }),
            declared('failed', { column: { expression: "'ERROR' = SeverityText", type: 'UInt8' } }),
            declared('body_text', { column: { expression: 'Body', index: 'text' } }),
          ],
          NO_INSTALLED_RESOURCES,
          tables,
        ),
      ).filter((step) => step.startsWith('metadata: ALTER TABLE otel_logs ADD')),
    ).toMatchInlineSnapshot(`
      [
        "metadata: ALTER TABLE otel_logs ADD COLUMN IF NOT EXISTS __nm_c2ffb9f0 String MATERIALIZED SeverityText = 'ERROR' CODEC(ZSTD(1))
        Adds the column __nm_c2ffb9f0 to otel_logs, storing \`SeverityText = 'ERROR'\` for resource "@frames/acceleration/otel.resources.json#is_error".",
        "metadata: ALTER TABLE otel_logs ADD INDEX IF NOT EXISTS __nm_35aafc63 Body TYPE text(tokenizer = 'splitByNonAlpha')
        Adds the text index __nm_35aafc63 on Body to otel_logs for resource "@frames/acceleration/otel.resources.json#body_text".",
      ]
    `);
  });

  it('refuses a column that names a measure or an aggregate scalar', () => {
    const tables = resourceTables(
      new Map([
        [
          `${HOST}#logs`,
          {
            table: 'otel_logs',
            scalars: new Map([['Requests', { title: 'Requests', expression: 'count()' }]]),
          },
        ],
      ]),
    );
    const declaration = declared('requests', { column: { expression: 'Requests' } });
    expect(clickhouseResourceSupport(declaration, contextOf([declaration], tables))).toEqual({
      ok: false,
      reason:
        '`Requests` is a measure or aggregate scalar of the view table; a column stores one value per row',
    });
  });

  it('installs indexes on eligible expressions and physical columns', () => {
    expect(
      serializeSteps(
        plan(
          'otel_logs',
          [
            declared('lower_body', { column: { expression: 'lower(Body)', index: 'text' } }),
            declared('severity', { column: { expression: 'SeverityNumber', index: 'minmax' } }),
          ],
          NO_INSTALLED_RESOURCES,
        ),
      ),
    ).toMatchInlineSnapshot(`
      [
        "ledger: Record the index __nm_c5d33cc9 as installed in the ledger of otel_logs",
        "metadata: ALTER TABLE otel_logs ADD INDEX IF NOT EXISTS __nm_c5d33cc9 lower(Body) TYPE text(tokenizer = 'splitByNonAlpha')
        Adds the text index __nm_c5d33cc9 on lower(Body) to otel_logs for resource "@frames/acceleration/otel.resources.json#lower_body".",
        "ledger: Record the index __nm_bf0eefb4 as installed in the ledger of otel_logs",
        "metadata: ALTER TABLE otel_logs ADD INDEX IF NOT EXISTS __nm_bf0eefb4 SeverityNumber TYPE minmax GRANULARITY 1
        Adds the minmax index __nm_bf0eefb4 on SeverityNumber to otel_logs for resource "@frames/acceleration/otel.resources.json#severity".",
        "mutation: ALTER TABLE otel_logs MATERIALIZE INDEX __nm_c5d33cc9
        Builds the index __nm_c5d33cc9 for the existing parts of otel_logs.",
        "ledger: Record the materialization of __nm_c5d33cc9 in the ledger of otel_logs",
        "mutation: ALTER TABLE otel_logs MATERIALIZE INDEX __nm_bf0eefb4
        Builds the index __nm_bf0eefb4 for the existing parts of otel_logs.",
        "ledger: Record the materialization of __nm_bf0eefb4 in the ledger of otel_logs",
      ]
    `);
  });

  it('infers stored column types and retains LowCardinality for strings', () => {
    expect({
      subscript: storedColumnType("ResourceAttributes['k8s.pod.name']", 'String'),
      numericSubscript: storedColumnType("Counts['k']", 'UInt64'),
      lowCardinality: storedColumnType('lower(ServiceName)', 'LowCardinality(String)'),
      nullable: storedColumnType("nullIf(ServiceName, '')", 'LowCardinality(Nullable(String))'),
      comparison: storedColumnType("StatusCode = 'Error'", 'LowCardinality(UInt8)'),
      plain: storedColumnType('toStartOfHour(Timestamp)', 'DateTime'),
    }).toEqual({
      subscript: 'LowCardinality(String)',
      numericSubscript: 'UInt64',
      lowCardinality: 'LowCardinality(String)',
      nullable: 'LowCardinality(Nullable(String))',
      comparison: 'UInt8',
      plain: 'DateTime',
    });
  });

  it('refuses a rollup whose shape is refused', () => {
    const support = (resource: DeclaredResource['resource']) => {
      const declaration = spans('resource', resource);
      return clickhouseResourceSupport(declaration, contextOf([declaration], SPANS_TABLES));
    };
    const messageTables = resourceTables(
      new Map([
        [
          SPANS,
          {
            table: 'otel_traces',
            scalars: new Map([
              ['Message', { title: 'Message', expression: 'Body' }],
              ['PodName', { title: 'PodName', expression: POD_NAME }],
              ['PodAlias', { title: 'PodAlias', expression: 'PodName' }],
            ]),
          },
        ],
      ]),
    );
    const message = spans('message', { column: { expression: 'Message' } });
    const podAlias = spans('pod_alias', { column: { expression: 'PodAlias' } });
    expect({
      column: support({ column: { expression: "toStartOfHour(Timestamp, 'UTC')" } }),
      drifting: support({ column: { expression: 'toStartOfHour(Timestamp)' } }),
      clock: support({ column: { expression: 'now()' } }),
      message: clickhouseResourceSupport(message, contextOf([message], messageTables)),
      podAlias: clickhouseResourceSupport(podAlias, contextOf([podAlias], messageTables)),
      rollup: support({
        rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['Requests'] },
      }),
      exact: support({
        rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['ExactLatency'] },
      }),
    }).toEqual({
      column: { ok: true },
      drifting: {
        ok: false,
        reason:
          '`toStartOfHour(Timestamp)` calls toStartOfHour without a time zone argument; a stored column evaluates it in the time zone of the inserting session',
      },
      clock: {
        ok: false,
        reason: '`now()` calls now(), which can return a different value for the same row',
      },
      message: {
        ok: false,
        reason:
          '`Message` is the physical column Body; declare an `index` or remove the column entry',
      },
      podAlias: { ok: true },
      rollup: { ok: true },
      exact: { ok: false, reason: 'measure ExactLatency: quantileExact over a quantileDD state' },
    });
    const refused = spans('by_service', {
      rollup: { grain: '7m', dimensions: [], measures: ['Requests'] },
    });
    expect(
      () =>
        planClickHouseResources(
          'otel_traces',
          [refused],
          NO_INSTALLED_RESOURCES,
          contextOf([refused], SPANS_TABLES),
        ).steps,
    ).toThrow(UnsupportedResourceError);
  });
});

const SPANS = '@opentelemetry/views/traces#spans';

const SPANS_BINDING: TableFixture = {
  table: 'otel_traces',
  timestamp: q.cached.syntax.expression('Timestamp'),
  scalars: new Map([
    ['Requests', { title: 'Requests', expression: 'count()' }],
    ['Errors', { title: 'Errors', expression: "countIf(StatusCode = 'Error')" }],
    ['ErrorRate', { title: 'Error rate', expression: 'Errors / Requests' }],
    ['ExactLatency', { title: 'Exact latency', expression: 'quantileExact(0.95)(Duration)' }],
  ]),
};

const SPANS_TABLES: ReadonlyMap<string, ResourceTable> = resourceTables(
  new Map([[SPANS, SPANS_BINDING]]),
);

function spans(key: string, resource: DeclaredResource['resource']): DeclaredResource {
  return { ...declared(key, resource), table: SPANS };
}

const ROLLUPS: DeclaredResource[] = [
  spans('pod', { column: { expression: POD_NAME } }),
  spans('by_pod/1m', {
    rollup: {
      grain: '1m',
      dimensions: ['ServiceName', { as: { pod: POD_NAME } }],
      measures: ['ErrorRate'],
      retention: '30d',
    },
  }),
  spans('by_pod/1h', {
    rollup: {
      grain: '1h',
      dimensions: ['ServiceName'],
      measures: ['ErrorRate'],
      finer: `${FILE}#by_pod/1m`,
    },
  }),
];

/** The rollup steps against `installed`, whose stable views read their own targets unless `stableViews` says otherwise. */
function planRollups(
  installed: InstalledResources,
  // The installer reads each stable view's source from the catalog, by name without the database.
  stableViews: ReadonlyMap<string, string> = new Map(
    installed.rollups.map((rollup) => [leafName(rollup.name), leafName(rollup.table)]),
  ),
) {
  return planRollupTable(installed, stableViews).steps;
}

function planRollupTable(
  installed: InstalledResources,
  stableViews: ReadonlyMap<string, string> = new Map(
    installed.rollups.map((rollup) => [leafName(rollup.name), leafName(rollup.table)]),
  ),
) {
  const rollups = typed(ROLLUPS, SPANS_TABLES);
  return planClickHouseResources(
    'otel_traces',
    rollups,
    installed,
    contextOf(rollups, SPANS_TABLES, stableViews, installed),
  );
}

/** Each change of `changes` as `<change> <kind> <declaration key>`. */
function serializeChanges(changes: readonly ResourceChange[]): string[] {
  return changes.map(({ change, kind, resource }) => `${change} ${kind} ${resource.split('#')[1]}`);
}

describe('the deployment name in a rollup', () => {
  it('stores the configured deployment name as a literal', () => {
    const tables = resourceTables(
      new Map([
        [
          SPANS,
          {
            ...SPANS_BINDING,
            where: clickhouseDialect.parseExpressionOrThrow(
              q.uncached,
              "ResourceAttributes['noemata.deployment.name'] = _deployment_name",
            ),
          },
        ],
      ]) satisfies ReadonlyMap<string, TableFixture>,
    );
    const rollups = [
      spans('requests/1m', {
        rollup: { grain: '1m', dimensions: ['ServiceName'], measures: ['Requests'] },
      }),
    ];
    const { steps } = planClickHouseResources(
      'otel_traces',
      rollups,
      NO_INSTALLED_RESOURCES,
      contextOf(rollups, tables),
    );
    const created = steps.flatMap((step) =>
      'cutover' in step ? [step.cutover.create.sql(CUTOVER)] : [],
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toContain("'default' AS _deployment_name FROM otel_traces");
  });
});

describe('resource changes', () => {
  it('plans new accelerators and reports no changes once they are installed', () => {
    const list = typed(DECLARED, LOGS_TABLES);
    const changes = (installed: InstalledResources) =>
      serializeChanges(
        planClickHouseResources(
          'otel_logs',
          list,
          installed,
          contextOf(list, LOGS_TABLES, new Map(), installed),
        ).changes,
      );

    expect({
      empty: changes(NO_INSTALLED_RESOURCES),
      installed: changes(installedAfter(plan('otel_logs', DECLARED, NO_INSTALLED_RESOURCES))),
    }).toEqual({
      empty: ['create column pod_name', 'create index pod_name', 'create projection by_pod'],
      installed: [],
    });
  });

  it('names the change of each rollup by its installed state', () => {
    const changes = (installed: InstalledResources) =>
      serializeChanges(planRollupTable(installed).changes);
    const state = (ready: boolean, retired: boolean, covered: { fromMs: number } | null) =>
      withRollups([
        { ready, retired, covered },
        { ready, retired, covered },
      ]);

    expect({
      absent: changes(NO_INSTALLED_RESOURCES),
      creating: changes(state(false, false, null)),
      backfilling: changes(state(false, false, { fromMs: NOW })),
      ready: changes(state(true, false, { fromMs: NOW })),
      retired: changes(state(true, true, { fromMs: NOW })),
    }).toMatchInlineSnapshot(`
      {
        "absent": [
          "create column pod",
          "create rollup by_pod/1m",
          "create rollup by_pod/1h",
        ],
        "backfilling": [
          "resume rollup by_pod/1m",
          "resume rollup by_pod/1h",
        ],
        "creating": [
          "resume rollup by_pod/1m",
          "resume rollup by_pod/1h",
        ],
        "ready": [],
        "retired": [
          "reinstate rollup by_pod/1m",
          "reinstate rollup by_pod/1h",
        ],
      }
    `);
  });
});

/** The declaration of each rollup of `ROLLUPS`, in plan order. */
const ROLLUP_DECLARATIONS = ROLLUPS.filter(({ resource }) => 'rollup' in resource).map(
  ({ name }) => name,
);

/** The retention each rollup of `ROLLUPS` declares, in plan order: 30 days, and none. */
const DECLARED_RETENTIONS_MS = [30 * 86_400_000, null];

/**
 * The installed resources after `steps`, with the rollups as `rollups`
 * describes them, keeping the retention each declares unless one is given.
 */
function withRollups(
  rollups: {
    ready: boolean;
    retired: boolean;
    covered: { fromMs: number } | null;
    retentionMs?: number | null;
  }[],
): InstalledResources {
  const targets = planRollups(NO_INSTALLED_RESOURCES).flatMap((step) =>
    'swap' in step ? [/SELECT \* FROM (\S+)$/.exec(step.swap.sql)![1]!] : [],
  );
  return {
    ...installedAfter(planRollups(NO_INSTALLED_RESOURCES)),
    rollups: targets.map((table, i) => ({
      table,
      name: table.replace(/__[0-9a-f]{8}$/, ''),
      hash: table.slice(-8),
      nullableColumns: new Set(),
      grainMs: 60_000,
      dimensions: [],
      measures: new Set(),
      from: null,
      ready: rollups[i]!.ready,
      retired: rollups[i]!.retired,
      retentionMs:
        rollups[i]!.retentionMs === undefined
          ? DECLARED_RETENTIONS_MS[i]!
          : rollups[i]!.retentionMs!,
      definition: {
        timestamp: q.uncached.ident('Timestamp'),
        dimensions: [],
        where: [],
        states: [],
      },
      covered:
        rollups[i]!.covered === null
          ? null
          : { fromMs: rollups[i]!.covered!.fromMs, toMs: Number.POSITIVE_INFINITY },
      owner: { declaration: ROLLUP_DECLARATIONS[i]!, frame_id: HOST },
    })),
  };
}

describe('planClickHouseResources for rollups', () => {
  it('plans inline rollup scalars like view scalars with the same definitions', () => {
    const tables = (scalars: [string, { title: string; expression: string }][]) =>
      resourceTables(
        new Map([
          [
            SPANS,
            {
              table: 'otel_traces',
              timestamp: q.cached.syntax.expression('Timestamp'),
              scalars: new Map(scalars),
            },
          ],
        ]) satisfies ReadonlyMap<string, TableFixture>,
      );
    const steps = (resource: DeclaredResource['resource'], view: ReturnType<typeof tables>) => {
      const rollups = [spans('by_status/1m', resource)];
      return serializeSteps(
        planClickHouseResources(
          'otel_traces',
          rollups,
          NO_INSTALLED_RESOURCES,
          contextOf(rollups, view),
        ).steps,
      );
    };

    const inline = steps(
      {
        rollup: {
          grain: '1m',
          dimensions: ['ServiceName', { as: { IsError: "StatusCode = 'Error'" } }],
          measures: [{ as: { Requests: 'count()', Slow: 'countIf(Duration > 300)' } }],
        },
      },
      tables([]),
    );
    const named = steps(
      {
        rollup: {
          grain: '1m',
          dimensions: ['ServiceName', 'IsError'],
          measures: ['Requests', 'Slow'],
        },
      },
      tables([
        ['IsError', { title: 'Is error', expression: "StatusCode = 'Error'" }],
        ['Requests', { title: 'Requests', expression: 'count()' }],
        ['Slow', { title: 'Slow', expression: 'countIf(Duration > 300)' }],
      ]),
    );

    expect(inline.length).toBeGreaterThan(0);
    expect(inline).toEqual(named);
  });

  it('creates the ledger, the targets and views after the accelerators, backfills finer rollups first, and swaps the stable views last', () => {
    expect(serializeSteps(planRollups(NO_INSTALLED_RESOURCES))).toMatchInlineSnapshot(`
      [
        "ledger: Record the column __nm_231ccdcf as installed in the ledger of otel_traces",
        "metadata: ALTER TABLE otel_traces ADD COLUMN IF NOT EXISTS __nm_231ccdcf LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name'] CODEC(ZSTD(1))
        Adds the column __nm_231ccdcf to otel_traces, storing \`ResourceAttributes['k8s.pod.name']\` for resource "@frames/acceleration/otel.resources.json#pod".",
        "metadata: ALTER TABLE otel_traces COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod","frame_id":"@opentelemetry/views/logs"}}'
        Records resource "@frames/acceleration/otel.resources.json#pod" as the owner of the column __nm_231ccdcf on otel_traces.",
        "ledger: Record default.noemata_rollup_by_pod_1m_925e63__26669e2d as creating in the ledger of otel_traces",
        "metadata: CREATE TABLE default.noemata_rollup_by_pod_1m_925e63__26669e2d ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, pod, _bucket) TTL toDateTime(_bucket) + INTERVAL 30 DAY SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, CAST(pod, if(startsWith(toTypeName(pod), 'LowCardinality(') AND NOT match(toTypeName(pod), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(pod), 16, length(toTypeName(pod)) - 16), toTypeName(pod))) AS pod, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) GROUP BY ServiceName, pod, _bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        Create the rollup table default.noemata_rollup_by_pod_1m_925e63__26669e2d",
        "cutover: Feed default.noemata_rollup_by_pod_1m_925e63__26669e2d through default.noemata_rollup_by_pod_1m_925e63__26669e2d_mv from rows at or after a cutover 30 s after its creation
        lead 30000 ms, aligned to 1000 ms
        probe: SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) WHERE Timestamp >= now64(3, 'UTC') - toIntervalMillisecond(3600000) GROUP BY ServiceName, pod, _bucket SETTINGS max_rows_to_read = 1000000, read_overflow_mode = 'break', session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1 FORMAT Null
        create: CREATE MATERIALIZED VIEW default.noemata_rollup_by_pod_1m_925e63__26669e2d_mv TO default.noemata_rollup_by_pod_1m_925e63__26669e2d AS SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) WHERE Timestamp >= fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC') GROUP BY ServiceName, pod, _bucket SETTINGS join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1
        discard: DROP VIEW IF EXISTS default.noemata_rollup_by_pod_1m_925e63__26669e2d_mv
        discard: Wait for running inserts to finish before dropping default.noemata_rollup_by_pod_1m_925e63__26669e2d
        discard: DROP TABLE IF EXISTS default.noemata_rollup_by_pod_1m_925e63__26669e2d
        discard: CREATE TABLE default.noemata_rollup_by_pod_1m_925e63__26669e2d ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, pod, _bucket) TTL toDateTime(_bucket) + INTERVAL 30 DAY SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, CAST(pod, if(startsWith(toTypeName(pod), 'LowCardinality(') AND NOT match(toTypeName(pod), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(pod), 16, length(toTypeName(pod)) - 16), toTypeName(pod))) AS pod, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) GROUP BY ServiceName, pod, _bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        record: {"update":{"name":"default.noemata_rollup_by_pod_1m_925e63__26669e2d","update":{"state":"backfilling","cutoverMs":1767225640000,"covered":{"fromMs":1767225640000,"toMs":1767225640000}}}}",
        "metadata: ALTER TABLE default.noemata_rollup_by_pod_1m_925e63__26669e2d MODIFY COMMENT '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#by_pod/1m","frame_id":"@opentelemetry/views/logs"}}'
        Record resource "@frames/acceleration/otel.resources.json#by_pod/1m" as the owner of default.noemata_rollup_by_pod_1m_925e63__26669e2d",
        "ledger: Record default.noemata_rollup_by_pod_1h_925e63__f1a71142 as creating in the ledger of otel_traces",
        "metadata: CREATE TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, _bucket) SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d) GROUP BY ServiceName, __coarse_bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        Create the rollup table default.noemata_rollup_by_pod_1h_925e63__f1a71142",
        "cutover: Feed default.noemata_rollup_by_pod_1h_925e63__f1a71142 through default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv from rows at or after a cutover 30 s after its creation
        lead 30000 ms, aligned to 60000 ms
        probe: -
        create: CREATE MATERIALIZED VIEW default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv TO default.noemata_rollup_by_pod_1h_925e63__f1a71142 AS SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d WHERE _bucket >= fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC')) GROUP BY ServiceName, __coarse_bucket SETTINGS join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1
        discard: DROP VIEW IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv
        discard: Wait for running inserts to finish before dropping default.noemata_rollup_by_pod_1h_925e63__f1a71142
        discard: DROP TABLE IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142
        discard: CREATE TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, _bucket) SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d) GROUP BY ServiceName, __coarse_bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        record: {"update":{"name":"default.noemata_rollup_by_pod_1h_925e63__f1a71142","update":{"state":"backfilling","cutoverMs":1767225640000,"covered":{"fromMs":1767225640000,"toMs":1767225640000}}}}",
        "metadata: ALTER TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 MODIFY COMMENT '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#by_pod/1h","frame_id":"@opentelemetry/views/logs"}}'
        Record resource "@frames/acceleration/otel.resources.json#by_pod/1h" as the owner of default.noemata_rollup_by_pod_1h_925e63__f1a71142",
        "mutation: ALTER TABLE otel_traces MATERIALIZE COLUMN __nm_231ccdcf
        Writes the column __nm_231ccdcf into the existing parts of otel_traces.",
        "ledger: Record the materialization of __nm_231ccdcf in the ledger of otel_traces",
        "backfill: Backfill default.noemata_rollup_by_pod_1m_925e63__26669e2d with the source rows below the cutover within its retention, one chunk per UTC day with source rows, newest first
        below the filled range of: default.noemata_rollup_by_pod_1m_925e63__26669e2d
        chunks: SELECT greatest(day * 86400000, 1764633660000) AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(Timestamp), 'UTC')), toUInt32(toDate(max(Timestamp), 'UTC')) + 1)) AS day FROM otel_traces WHERE toDate(Timestamp) >= '2025-12-01' AND toDate(Timestamp) <= '2026-01-02' GROUP BY toDate(Timestamp)) WHERE day * 86400000 + 86400000 > 1764633660000 AND day * 86400000 < 1767225640000 GROUP BY day
        chunk: INSERT INTO default.noemata_rollup_by_pod_1m_925e63__26669e2d SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) WHERE Timestamp >= fromUnixTimestamp64Milli(toInt64(1767139240000), 'UTC') AND Timestamp < fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC') GROUP BY ServiceName, pod, _bucket SETTINGS insert_deduplication_token = 'default.noemata_rollup_by_pod_1m_925e63__26669e2d:1767139240000:1767225640000', session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        progress: {"update":{"name":"default.noemata_rollup_by_pod_1m_925e63__26669e2d","update":{"coveredFromMs":1767139240000,"state":"ready","readyAt":"now"}}}",
        "backfill: Backfill default.noemata_rollup_by_pod_1h_925e63__f1a71142 with the source rows below the cutover, one chunk per UTC day with source rows, newest first
        below the filled range of: default.noemata_rollup_by_pod_1h_925e63__f1a71142
        chunks: SELECT day * 86400000 AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(Timestamp), 'UTC')), toUInt32(toDate(max(Timestamp), 'UTC')) + 1)) AS day FROM otel_traces WHERE toDate(Timestamp) <= '2026-01-02' GROUP BY toDate(Timestamp)) WHERE day * 86400000 < 1767225640000 GROUP BY day
        chunk: INSERT INTO default.noemata_rollup_by_pod_1h_925e63__f1a71142 SELECT ServiceName, toStartOfInterval(Timestamp, INTERVAL 1 HOUR, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli(toInt64(1767139240000), 'UTC') AND Timestamp < fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC') GROUP BY ServiceName, _bucket SETTINGS insert_deduplication_token = 'default.noemata_rollup_by_pod_1h_925e63__f1a71142:1767139240000:1767225640000', session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        progress: {"update":{"name":"default.noemata_rollup_by_pod_1h_925e63__f1a71142","update":{"coveredFromMs":1767139240000,"state":"ready","readyAt":"now"}}}",
        "swap: CREATE OR REPLACE VIEW default.noemata_rollup_by_pod_1m_925e63 AS SELECT * FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d
        Point default.noemata_rollup_by_pod_1m_925e63 at default.noemata_rollup_by_pod_1m_925e63__26669e2d",
        "swap: CREATE OR REPLACE VIEW default.noemata_rollup_by_pod_1h_925e63 AS SELECT * FROM default.noemata_rollup_by_pod_1h_925e63__f1a71142
        Point default.noemata_rollup_by_pod_1h_925e63 at default.noemata_rollup_by_pod_1h_925e63__f1a71142",
      ]
    `);
  });

  it('records the frame that now hosts the declarations of ready rollups, and comments their targets', () => {
    const installed = withRollups([
      { ready: true, retired: false, covered: { fromMs: 0 } },
      { ready: true, retired: false, covered: { fromMs: 0 } },
    ]);
    const hosted = typed(ROLLUPS, SPANS_TABLES).map((declaration) => ({
      ...declaration,
      frameId: 'services/checkout',
    }));
    const stableViews = new Map(
      installed.rollups.map((rollup) => [leafName(rollup.name), leafName(rollup.table)]),
    );
    expect(
      serializeSteps(
        planClickHouseResources(
          'otel_traces',
          hosted,
          installed,
          contextOf(hosted, SPANS_TABLES, stableViews, installed),
        ).steps,
      ),
    ).toMatchInlineSnapshot(`
      [
        "ledger: Record @frames/acceleration/otel.resources.json#pod of frame services/checkout as the declaration of __nm_231ccdcf in the ledger of otel_traces",
        "metadata: ALTER TABLE otel_traces COMMENT COLUMN __nm_231ccdcf '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#pod","frame_id":"services/checkout"}}'
        Records resource "@frames/acceleration/otel.resources.json#pod" as the owner of the column __nm_231ccdcf on otel_traces.",
        "ledger: Record @frames/acceleration/otel.resources.json#by_pod/1m of frame services/checkout as the declaration of default.noemata_rollup_by_pod_1m_925e63__26669e2d in the ledger of otel_traces",
        "metadata: ALTER TABLE default.noemata_rollup_by_pod_1m_925e63__26669e2d MODIFY COMMENT '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#by_pod/1m","frame_id":"services/checkout"}}'
        Record resource "@frames/acceleration/otel.resources.json#by_pod/1m" as the owner of default.noemata_rollup_by_pod_1m_925e63__26669e2d",
        "ledger: Record @frames/acceleration/otel.resources.json#by_pod/1h of frame services/checkout as the declaration of default.noemata_rollup_by_pod_1h_925e63__f1a71142 in the ledger of otel_traces",
        "metadata: ALTER TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 MODIFY COMMENT '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#by_pod/1h","frame_id":"services/checkout"}}'
        Record resource "@frames/acceleration/otel.resources.json#by_pod/1h" as the owner of default.noemata_rollup_by_pod_1h_925e63__f1a71142",
      ]
    `);
  });

  it('plans nothing for a ready rollup under the same hash', () => {
    const installed = withRollups([
      { ready: true, retired: false, covered: { fromMs: 0 } },
      { ready: true, retired: false, covered: { fromMs: 0 } },
    ]);
    expect(planRollups(installed)).toEqual([]);
  });

  it('re-points the stable view of a ready rollup that does not read its target', () => {
    const installed = withRollups([
      { ready: true, retired: false, covered: { fromMs: 0 } },
      { ready: true, retired: false, covered: { fromMs: 0 } },
    ]);
    const [first, second] = installed.rollups;
    const steps = planRollups(
      installed,
      new Map([[leafName(second!.name), leafName(second!.table)]]),
    );
    expect(steps.map((step) => ('swap' in step ? step.swap.sql : 'other'))).toEqual([
      `CREATE OR REPLACE VIEW ${first!.name} AS SELECT * FROM ${first!.table}`,
    ]);
  });

  it('changes the TTL of a ready rollup whose declared retention changed, and records it', () => {
    const installed = withRollups([
      { ready: true, retired: false, covered: { fromMs: 0 }, retentionMs: 7 * 86_400_000 },
      { ready: true, retired: false, covered: { fromMs: 0 }, retentionMs: 86_400_000 },
    ]);
    const recorded = (name: string, coveredFromMs: number, retentionMs: number | null) => ({
      update: {
        name,
        update: {
          shape: expect.objectContaining({ retentionMs }),
          coveredFromMs,
        },
      },
    });
    expect(
      planRollups(installed).map((step) =>
        'metadata' in step ? step.metadata.sql : 'ledger' in step ? step.ledger.changes : step,
      ),
    ).toEqual([
      'ALTER TABLE default.noemata_rollup_by_pod_1m_925e63__26669e2d MODIFY TTL toDateTime(_bucket) + INTERVAL 30 DAY SETTINGS mutations_sync = 2',
      [recorded('default.noemata_rollup_by_pod_1m_925e63__26669e2d', 1766620860000, 2592000000)],
      'ALTER TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 REMOVE TTL',
      [recorded('default.noemata_rollup_by_pod_1h_925e63__f1a71142', 1767142800000, null)],
    ]);
  });

  it('backfills a cascade from its finer variant and the view table', () => {
    const DAY = 86_400_000;
    const held = Date.UTC(2025, 11, 30);
    const coarse = planRollups(
      withRollups([
        { ready: true, retired: false, covered: { fromMs: held } },
        { ready: false, retired: false, covered: null },
      ]),
    ).flatMap((step) => ('backfill' in step ? [step.backfill] : []));
    expect(coarse.map(({ object }) => object)).toEqual([
      'default.noemata_rollup_by_pod_1h_925e63__f1a71142',
    ]);
    const reads = (fromMs: number) =>
      /FROM (\S+)/.exec(coarse[0]!.chunk.sql({ fromMs, toMs: fromMs + DAY }))![1];
    expect({
      held: reads(held),
      before: reads(held - DAY),
    }).toEqual({ held: '(SELECT', before: 'otel_traces' });
    expect(coarse[0]!.chunks.sql({ toMs: held + DAY, nowMs: held + DAY })).toMatchInlineSnapshot(
      `"SELECT day * 86400000 AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(Timestamp), 'UTC')), toUInt32(toDate(max(Timestamp), 'UTC')) + 1)) AS day FROM otel_traces WHERE toDate(Timestamp) <= '2025-12-30' GROUP BY toDate(Timestamp)) WHERE day * 86400000 < 1767052800000 GROUP BY day UNION ALL SELECT greatest(day * 86400000, 1767052800000) AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(_bucket), 'UTC')), toUInt32(toDate(max(_bucket), 'UTC')) + 1)) AS day FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d WHERE toDate(_bucket) >= '2025-12-29' AND toDate(_bucket) <= '2025-12-31' GROUP BY toDate(_bucket)) WHERE day * 86400000 + 86400000 > 1767052800000 AND day * 86400000 < 1767139200000 GROUP BY day"`,
    );
    expect(coarse[0]!.chunk.sql({ fromMs: held, toMs: held + DAY })).toContain(
      'FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d',
    );
  });

  it('resumes a stopped backfill, recreates a rollup left in creating, and reinstates a retired one', () => {
    const resumed = Date.UTC(2025, 11, 30);
    expect(
      serializeSteps(
        planRollups(
          withRollups([
            { ready: false, retired: false, covered: { fromMs: resumed } },
            { ready: false, retired: false, covered: null },
          ]),
        ),
      ),
    ).toMatchInlineSnapshot(`
      [
        "metadata: DROP VIEW IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv
        Drop default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv, which an interrupted installation may have left behind",
        "drain: Wait for running inserts to finish before dropping default.noemata_rollup_by_pod_1h_925e63__f1a71142",
        "metadata: DROP TABLE IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142
        Drop default.noemata_rollup_by_pod_1h_925e63__f1a71142, which an interrupted installation may have left behind",
        "ledger: Record default.noemata_rollup_by_pod_1h_925e63__f1a71142 as creating in the ledger of otel_traces",
        "metadata: CREATE TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, _bucket) SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d) GROUP BY ServiceName, __coarse_bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        Create the rollup table default.noemata_rollup_by_pod_1h_925e63__f1a71142",
        "cutover: Feed default.noemata_rollup_by_pod_1h_925e63__f1a71142 through default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv from rows at or after a cutover 30 s after its creation
        lead 30000 ms, aligned to 60000 ms
        probe: -
        create: CREATE MATERIALIZED VIEW default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv TO default.noemata_rollup_by_pod_1h_925e63__f1a71142 AS SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d WHERE _bucket >= fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC')) GROUP BY ServiceName, __coarse_bucket SETTINGS join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1
        discard: DROP VIEW IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142_mv
        discard: Wait for running inserts to finish before dropping default.noemata_rollup_by_pod_1h_925e63__f1a71142
        discard: DROP TABLE IF EXISTS default.noemata_rollup_by_pod_1h_925e63__f1a71142
        discard: CREATE TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 ENGINE = AggregatingMergeTree PARTITION BY toDate(_bucket) ORDER BY (ServiceName, _bucket) SETTINGS allow_nullable_key = 1, non_replicated_deduplication_window = 1000 EMPTY AS SELECT CAST(ServiceName, if(startsWith(toTypeName(ServiceName), 'LowCardinality(') AND NOT match(toTypeName(ServiceName), '^LowCardinality[(](Nullable[(])?(Fixed)?String'), substring(toTypeName(ServiceName), 16, length(toTypeName(ServiceName)) - 16), toTypeName(ServiceName))) AS ServiceName, _bucket, Errors__0, Requests__0 FROM (SELECT ServiceName, __coarse_bucket AS _bucket, sumSimpleState(Errors__0) AS Errors__0, sumSimpleState(Requests__0) AS Requests__0 FROM (SELECT *, toStartOfInterval(_bucket, INTERVAL 1 HOUR, 'UTC') AS __coarse_bucket FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d) GROUP BY ServiceName, __coarse_bucket) SETTINGS session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        record: {"update":{"name":"default.noemata_rollup_by_pod_1h_925e63__f1a71142","update":{"state":"backfilling","cutoverMs":1767225640000,"covered":{"fromMs":1767225640000,"toMs":1767225640000}}}}",
        "metadata: ALTER TABLE default.noemata_rollup_by_pod_1h_925e63__f1a71142 MODIFY COMMENT '{"noemata":{"declaration":"@frames/acceleration/otel.resources.json#by_pod/1h","frame_id":"@opentelemetry/views/logs"}}'
        Record resource "@frames/acceleration/otel.resources.json#by_pod/1h" as the owner of default.noemata_rollup_by_pod_1h_925e63__f1a71142",
        "backfill: Backfill default.noemata_rollup_by_pod_1m_925e63__26669e2d with the source rows below the cutover within its retention, one chunk per UTC day with source rows, newest first
        below the filled range of: default.noemata_rollup_by_pod_1m_925e63__26669e2d
        chunks: SELECT greatest(day * 86400000, 1764633660000) AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(Timestamp), 'UTC')), toUInt32(toDate(max(Timestamp), 'UTC')) + 1)) AS day FROM otel_traces WHERE toDate(Timestamp) >= '2025-12-01' AND toDate(Timestamp) <= '2026-01-02' GROUP BY toDate(Timestamp)) WHERE day * 86400000 + 86400000 > 1764633660000 AND day * 86400000 < 1767225640000 GROUP BY day
        chunk: INSERT INTO default.noemata_rollup_by_pod_1m_925e63__26669e2d SELECT ServiceName, pod, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM (SELECT * EXCEPT (pod), ResourceAttributes['k8s.pod.name'] AS pod FROM otel_traces) WHERE Timestamp >= fromUnixTimestamp64Milli(toInt64(1767139240000), 'UTC') AND Timestamp < fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC') GROUP BY ServiceName, pod, _bucket SETTINGS insert_deduplication_token = 'default.noemata_rollup_by_pod_1m_925e63__26669e2d:1767139240000:1767225640000', session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        progress: {"update":{"name":"default.noemata_rollup_by_pod_1m_925e63__26669e2d","update":{"coveredFromMs":1767139240000,"state":"ready","readyAt":"now"}}}",
        "backfill: Backfill default.noemata_rollup_by_pod_1h_925e63__f1a71142 with the source rows below the cutover, one chunk per UTC day with source rows, newest first
        below the filled range of: default.noemata_rollup_by_pod_1h_925e63__f1a71142
        chunks: SELECT day * 86400000 AS from_ms FROM (SELECT arrayJoin(range(toUInt32(toDate(min(Timestamp), 'UTC')), toUInt32(toDate(max(Timestamp), 'UTC')) + 1)) AS day FROM otel_traces WHERE toDate(Timestamp) <= '2026-01-02' GROUP BY toDate(Timestamp)) WHERE day * 86400000 < 1767225640000 GROUP BY day
        chunk: INSERT INTO default.noemata_rollup_by_pod_1h_925e63__f1a71142 SELECT ServiceName, toStartOfInterval(Timestamp, INTERVAL 1 HOUR, 'UTC') AS _bucket, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS Errors__0, sumSimpleState(toUInt64(1)) AS Requests__0 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli(toInt64(1767139240000), 'UTC') AND Timestamp < fromUnixTimestamp64Milli(toInt64(1767225640000), 'UTC') GROUP BY ServiceName, _bucket SETTINGS insert_deduplication_token = 'default.noemata_rollup_by_pod_1h_925e63__f1a71142:1767139240000:1767225640000', session_timezone = 'UTC', join_default_strictness = 'ALL', join_use_nulls = 0, aggregate_functions_null_for_empty = 0, cast_keep_nullable = 0, enable_global_with_statement = 1, prefer_column_name_to_alias = 0, transform_null_in = 0, asterisk_include_materialized_columns = 1, asterisk_include_alias_columns = 1, enable_analyzer = 1
        progress: {"update":{"name":"default.noemata_rollup_by_pod_1h_925e63__f1a71142","update":{"coveredFromMs":1767139240000,"state":"ready","readyAt":"now"}}}",
        "swap: CREATE OR REPLACE VIEW default.noemata_rollup_by_pod_1m_925e63 AS SELECT * FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d
        Point default.noemata_rollup_by_pod_1m_925e63 at default.noemata_rollup_by_pod_1m_925e63__26669e2d",
        "swap: CREATE OR REPLACE VIEW default.noemata_rollup_by_pod_1h_925e63 AS SELECT * FROM default.noemata_rollup_by_pod_1h_925e63__f1a71142
        Point default.noemata_rollup_by_pod_1h_925e63 at default.noemata_rollup_by_pod_1h_925e63__f1a71142",
      ]
    `);
    expect(
      serializeSteps(
        planRollups(
          withRollups([
            { ready: true, retired: true, covered: { fromMs: 0 } },
            { ready: true, retired: false, covered: { fromMs: 0 } },
          ]),
        ),
      ),
    ).toMatchInlineSnapshot(`
      [
        "ledger: Remove the retirement of default.noemata_rollup_by_pod_1m_925e63__26669e2d in the ledger of otel_traces",
        "swap: CREATE OR REPLACE VIEW default.noemata_rollup_by_pod_1m_925e63 AS SELECT * FROM default.noemata_rollup_by_pod_1m_925e63__26669e2d
        Point default.noemata_rollup_by_pod_1m_925e63 at default.noemata_rollup_by_pod_1m_925e63__26669e2d",
      ]
    `);
  });
});

describe('clickhouseRollupShapes', () => {
  it('names objects in the deployment database and hashes the source name used by the view', () => {
    const qualifiedTables = resourceTables(
      new Map([[SPANS, { ...SPANS_BINDING, table: 'otel.otel_traces' }]]),
    );
    const names = (tables: typeof SPANS_TABLES, deployment: string | null) =>
      [...clickhouseRollupShapes(contextOf(ROLLUPS, tables), deployment)].map(([name, result]) =>
        'shape' in result
          ? {
              name,
              hash: result.shape.hash.slice(0, 8),
              target: result.shape.target,
              materializedView: result.shape.materializedView,
              stable: result.shape.stable,
            }
          : { name, refused: result.refused },
      );
    expect({
      named: names(SPANS_TABLES, 'noemata'),
      // The deployment database does not affect the hash.
      sameHash: names(SPANS_TABLES, null).map(({ hash }) => hash),
      // A source in another database keeps the objects in the deployment database.
      qualified: names(qualifiedTables, 'noemata').map(({ target, stable }) => ({
        target,
        stable,
      })),
    }).toMatchInlineSnapshot(`
      {
        "named": [
          {
            "hash": "26669e2d",
            "materializedView": "noemata.noemata_rollup_by_pod_1m_925e63__26669e2d_mv",
            "name": "@frames/acceleration/otel.resources.json#by_pod/1m",
            "stable": "noemata.noemata_rollup_by_pod_1m_925e63",
            "target": "noemata.noemata_rollup_by_pod_1m_925e63__26669e2d",
          },
          {
            "hash": "f1a71142",
            "materializedView": "noemata.noemata_rollup_by_pod_1h_925e63__f1a71142_mv",
            "name": "@frames/acceleration/otel.resources.json#by_pod/1h",
            "stable": "noemata.noemata_rollup_by_pod_1h_925e63",
            "target": "noemata.noemata_rollup_by_pod_1h_925e63__f1a71142",
          },
        ],
        "qualified": [
          {
            "stable": "noemata.noemata_rollup_by_pod_1m_925e63",
            "target": "noemata.noemata_rollup_by_pod_1m_925e63__1b0bda35",
          },
          {
            "stable": "noemata.noemata_rollup_by_pod_1h_925e63",
            "target": "noemata.noemata_rollup_by_pod_1h_925e63__5ff8b44f",
          },
        ],
        "sameHash": [
          "26669e2d",
          "f1a71142",
        ],
      }
    `);
  });
});

describe('derivedRollupShape', () => {
  it('derives the shape clickhouseRollupShapes derives for each declaration', () => {
    const context = contextOf(ROLLUPS, SPANS_TABLES);
    const shapes = clickhouseRollupShapes(context, 'noemata');
    const summary = (result: ReturnType<typeof derivedRollupShape>) =>
      result === undefined
        ? null
        : 'shape' in result
          ? {
              hash: result.shape.hash,
              target: result.shape.target,
              cascade: result.tableShape?.hash,
            }
          : { refused: result.refused };
    const derived = ROLLUPS.map(({ name }) =>
      summary(derivedRollupShape(context, name, 'noemata')),
    );
    expect({
      declares: derived.map((shape) => shape !== null),
      same: derived.every(
        (shape, index) =>
          shape === null || isDeepStrictEqual(shape, summary(shapes.get(ROLLUPS[index]!.name))),
      ),
    }).toEqual({ declares: [false, true, true], same: true });
  });
});

/** Converts catalog-listed `__nm_*` objects to installed-resource metadata. */
function presentIn(installed: InstalledResources): Accelerator[] {
  return [
    ...[...installed.columns.values()].map(({ name, owner }): Accelerator => ({
      kind: 'column',
      name,
      comment: owner === null ? '' : resourceComment(owner),
    })),
    ...installed.indexes.map(({ name }): Accelerator => ({ kind: 'index', name, comment: '' })),
    ...installed.projections.map(({ name }): Accelerator => ({
      kind: 'projection',
      name,
      comment: '',
    })),
  ].filter(({ name }) => name.startsWith('__nm_'));
}

/** Returns removal steps for catalog-listed objects outside `keep`. */
function removal(
  installed: InstalledResources,
  keep: ReadonlySet<string>,
  present: readonly Accelerator[] = presentIn(installed),
) {
  return planClickHouseResourceRemoval(
    'otel_logs',
    droppableAccelerators(installed, present, keep),
  );
}

describe('planClickHouseResourceRemoval', () => {
  const installed = installedAfter(plan('otel_logs', DECLARED, NO_INSTALLED_RESOURCES));

  it('drops unused projections before indexes and columns', () => {
    expect(serializeSteps(removal(installed, new Set()))).toMatchInlineSnapshot(`
      [
        "mutation: ALTER TABLE otel_logs DROP PROJECTION IF EXISTS __nm_a9588e49
        Drops the projection __nm_a9588e49 from otel_logs. No declaration uses this object.",
        "mutation: ALTER TABLE otel_logs DROP INDEX IF EXISTS __nm_50b3a661
        Drops the index __nm_50b3a661 from otel_logs. No declaration uses this object.",
        "mutation: ALTER TABLE otel_logs DROP COLUMN IF EXISTS __nm_231ccdcf
        Drops the column __nm_231ccdcf from otel_logs. No declaration uses this object.",
      ]
    `);
  });

  it('drops nothing the declarations keep', () => {
    expect(
      removal(installed, clickhouseResourceNames(typed(DECLARED), installed, contextOf(DECLARED))),
    ).toEqual([]);
  });

  it('keeps a column that an index it does not own reads', () => {
    const [column] = [...installed.columns.values()];
    const withForeignIndex: InstalledResources = {
      ...installed,
      indexes: [
        {
          name: 'idx_pod',
          expression: q.uncached.ident(column!.name),
          type: 'bloom_filter(0.01)',
          owner: null,
          materialized: true,
        },
      ],
    };
    expect(serializeSteps(removal(withForeignIndex, new Set()))).toMatchInlineSnapshot(`
      [
        "mutation: ALTER TABLE otel_logs DROP PROJECTION IF EXISTS __nm_a9588e49
        Drops the projection __nm_a9588e49 from otel_logs. No declaration uses this object.",
      ]
    `);
  });

  it('drops a catalog-listed column omitted from discovery', () => {
    expect(
      removal(NO_INSTALLED_RESOURCES, new Set(), [
        { kind: 'column', name: '__nm_shadowed', comment: '' },
      ]).map((action) => ('mutation' in action ? action.mutation.sql : action)),
    ).toEqual(['ALTER TABLE otel_logs DROP COLUMN IF EXISTS __nm_shadowed']);
  });
});

function ownerEntry({ name, declaration, frameId }: LedgerResourceBase) {
  return [name, { declaration, frame_id: frameId }] as const;
}

describe('clickhouseResourceSupport for projections', () => {
  /** The `logs` view defines scalars over two resource attributes. */
  const VIEW: FrameDefinition = {
    view: {
      tables: {
        logs: {
          table: {
            from: 'otel_logs',
            timestamp: 'Timestamp',
            with: {
              ServiceVersion: "ResourceAttributes['service.version']",
              Environment: "ResourceAttributes['deployment.environment']",
            },
          },
        },
      },
    },
  };
  const IMPORTER: FrameDefinition = {
    view: { imports: { 'views/logs': { tables: ['logs'] } }, tables: {} },
  };

  it('accepts stored columns bound to the projection table or a table in its chain', async () => {
    const projection = (order_by: string[]) => ({
      enabled: true,
      projection: { table: 'logs', order_by: [...order_by, 'Timestamp'] },
    });
    const fixture = await createFrameFixture({
      '@frames/views/logs.frame.json': VIEW,
      '@frames/views/logs/acceleration.resources.json': {
        resources: {
          version: { enabled: true, column: { table: 'logs', expression: 'ServiceVersion' } },
          base_environment: projection(['Environment']),
          base_version: projection(['ServiceVersion']),
        },
      },
      '@frames/services/index.frame.json': IMPORTER,
      '@frames/services/acceleration.resources.json': {
        resources: {
          environment: { enabled: true, column: { table: 'logs', expression: 'Environment' } },
          imported_version: projection(["ResourceAttributes['service.version']"]),
          own_environment: projection(['Environment']),
          physical: projection(['ServiceName']),
        },
      },
    });
    const store = fixture.store({
      dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
      resources: {
        deployment: 'default',
        dialect: clickhouseViewDialect,
        supports: () => ({ ok: true }),
        projectionItem,
        columnType: clickhouseColumnType,
        columnCodec: clickhouseColumnCodec,
        indexType: clickhouseIndexType,
      },
    });
    const { tables, views } = await store.resourceDeclarations();
    const all = [...tables.values()].flat();
    const context = contextOf(all, views);
    expect(
      Object.fromEntries(
        all
          .filter(({ resource }) => 'projection' in resource)
          .map((declaration) => {
            const support = clickhouseResourceSupport(declaration, context);
            return [declaration.name, support.ok ? 'ok' : support.reason];
          }),
      ),
    ).toEqual({
      // The column for `Environment` is bound to `services#logs`, which imports `views/logs#logs`.
      '@frames/views/logs/acceleration.resources.json#base_environment':
        'no enabled column resource stores `Environment` on view table views/logs#logs or a table it imports or derives from',
      '@frames/views/logs/acceleration.resources.json#base_version': 'ok',
      '@frames/services/acceleration.resources.json#imported_version': 'ok',
      '@frames/services/acceleration.resources.json#own_environment': 'ok',
      '@frames/services/acceleration.resources.json#physical': 'ok',
    });
  });
});
