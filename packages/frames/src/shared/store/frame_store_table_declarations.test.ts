import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { DEPLOYMENT_SETTINGS_PATH } from '@noemata/cwd/deployment/settings';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type {
  ResourcesFileDefinition,
  ResourcesFileDefinitionOverride,
  TableEntry,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import type { ResourceChecks } from '../db/resources/check_resources.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import type { FrameStore } from './frame_store.ts';

/** Flushes enough macrotasks for the store to process a file change. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const CHECKS: ResourceChecks = {
  deployment: 'noemata',
  dialect: passThroughViewDialect(clickhouseDialect),
  supports: () => ({ ok: true }),
  projectionItem: testProjectionItem(clickhouseDialect),
  columnType: testColumnType,
  columnCodec: testColumnCodec,
  indexType: testIndexType,
};

const LOGS: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const COLUMNS = {
  Timestamp: { type: 'DateTime64(9)' },
  ServiceName: { type: 'LowCardinality(String)' },
  Body: { type: 'String' },
};

/** The fields of a managed table over {@link COLUMNS}. */
const MANAGED: TableEntry = {
  managed: true,
  columns: COLUMNS,
  engine: { merge_tree: {} },
  order_by: ['ServiceName', 'Timestamp'],
  partition_by: 'toDate(Timestamp)',
  retention: { column: 'Timestamp', keep: '7d' },
};

const LOGS_TABLES = '@frames/logs/tables.resources.json';
const COST_TABLES = '@frames/cost/tables.resources.json';
const ARCHIVE_TABLES = '@frames/archive/tables.resources.json';
const MORE_LOGS_TABLES = '@frames/logs/more.resources.json';

async function fixtureWith(files: Record<string, FrameFixtureFile>) {
  return createFrameFixture({
    '@frames/logs/index.frame.json': LOGS,
    '@frames/cost/index.frame.json': LOGS,
    '@frames/archive/index.frame.json': LOGS,
    ...files,
  });
}

/** The `validateAll` errors by file path, as `pointer message` lines. */
async function validationErrors(
  store: FrameStore,
  only?: ReadonlySet<string>,
): Promise<Record<string, string[]>> {
  const { diagnostics } = await store.validateAll(only === undefined ? undefined : { only });
  return serializeDiagnosticsById(diagnostics.errors);
}

describe('table entries of resources files', () => {
  it('validates a managed declaration and a declaration of some of its columns', async () => {
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: { otel_logs: { enabled: true, table: MANAGED } },
      } satisfies ResourcesFileDefinition,
      [COST_TABLES]: {
        resources: {
          otel_logs: {
            enabled: true,
            table: {
              managed: false,
              columns: { Timestamp: COLUMNS.Timestamp, Body: COLUMNS.Body },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
    });
    expect(await validationErrors(fixture.store({ resources: CHECKS }))).toEqual({});
  });

  it('reports the issues of a declaration and its conflicts with other declarations at their fields', async () => {
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: {
          otel_logs: { enabled: true, table: MANAGED },
          unmanageable: {
            enabled: true,
            table: {
              managed: true,
              columns: { Id: { type: 'Map(String' } },
              order_by: ['TraceId'],
            },
          },
          query_log: { enabled: true, table: { managed: false, columns: COLUMNS } },
          query_log_view: {
            enabled: true,
            inline_view: { name: 'query_log', query: { from: 'system.query_log' } },
          },
        },
      } satisfies ResourcesFileDefinition,
      [MORE_LOGS_TABLES]: {
        resources: {
          logs_again: {
            enabled: true,
            table: { ...MANAGED, name: 'otel_logs', database: 'archive' },
          },
        },
      } satisfies ResourcesFileDefinition,
      [COST_TABLES]: {
        resources: {
          otel_logs: {
            enabled: true,
            table: {
              managed: false,
              columns: {
                Timestamp: COLUMNS.Timestamp,
                ServiceName: { type: 'String' },
                SeverityText: { type: 'String' },
              },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
      [ARCHIVE_TABLES]: {
        resources: {
          otel_logs: { enabled: true, table: { ...MANAGED, database: 'archive' } },
        },
      } satisfies ResourcesFileDefinition,
    });
    const store = fixture.store({ resources: CHECKS });
    expect({
      all: await validationErrors(store),
      selected: Object.keys(await validationErrors(store, new Set([COST_TABLES]))),
    }).toEqual({
      all: {
        [ARCHIVE_TABLES]: [
          `/resources/otel_logs/table/managed Resource "otel_logs": ${MORE_LOGS_TABLES}#logs_again also manages archive.otel_logs. Set \`managed: false\` on every declaration of the table but one.`,
        ],
        [COST_TABLES]: [
          `/resources/otel_logs/table/columns/ServiceName/type Resource "otel_logs": column "ServiceName" has the type \`String\`, and ${LOGS_TABLES}#otel_logs, which manages otel_logs, declares \`LowCardinality(String)\`.`,
          `/resources/otel_logs/table/columns/SeverityText Resource "otel_logs": ${LOGS_TABLES}#otel_logs, which manages otel_logs, declares no column "SeverityText".`,
        ],
        [MORE_LOGS_TABLES]: [
          `/resources/logs_again/table/managed Resource "logs_again": ${ARCHIVE_TABLES}#otel_logs also manages archive.otel_logs. Set \`managed: false\` on every declaration of the table but one.`,
          `/resources/logs_again/table/name Resource "logs_again": ${LOGS_TABLES}#otel_logs also declares a table named "otel_logs" on frame "logs".`,
        ],
        [LOGS_TABLES]: [
          `/resources/otel_logs/table Resource "otel_logs": ${MORE_LOGS_TABLES}#logs_again also declares a table named "otel_logs" on frame "logs".`,
          '/resources/unmanageable/table Resource "unmanageable": a managed table requires `engine`.',
          '/resources/unmanageable/table/columns/Id/type Resource "unmanageable": `Map(String` does not parse as a column type: expected ) at offset 10.',
          '/resources/unmanageable/table/order_by/0 Resource "unmanageable": `TraceId` reads "TraceId", which `columns` does not declare.',
          `/resources/query_log/table Resource "query_log": the inline view ${LOGS_TABLES}#query_log_view on frame "logs" is also named "query_log". Rename the inline view, or disable one of the entries.`,
        ],
        // The view of a frame with two enabled entries of one name does not resolve.
        logs: [
          `/ The name "otel_logs" is enabled in both ${MORE_LOGS_TABLES}#logs_again and ${LOGS_TABLES}#otel_logs. A frame enables one \`table\` or \`inline_view\` entry per name; disable the other entry.`,
        ],
      },
      selected: [COST_TABLES],
    });
  });

  it('evaluates `managed` from the deployment settings, and again when the settings change', async () => {
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: {
          otel_logs: {
            enabled: true,
            table: {
              ...MANAGED,
              managed: {
                '@expr/case': {
                  lookup: {
                    from: {
                      '@expr/get': {
                        from: {
                          '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } },
                        },
                        path: 'value',
                      },
                    },
                    null: false,
                    default: true,
                  },
                },
              },
            },
          },
          text: {
            enabled: true,
            table: { managed: { '@expr/literal': 'yes' }, columns: COLUMNS },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = fixture.store({ resources: CHECKS });
    const managed = async () =>
      (await store.listResources()).entries.map(({ name, definition }) => [
        name,
        'table' in definition ? definition.table.managed : null,
      ]);
    const clustered = await managed();
    const errors = await validationErrors(store);
    await fixture.write(
      DEPLOYMENT_SETTINGS_PATH,
      JSON.stringify({ db: { clickhouse: { cluster: null } } }),
    );
    await flush();
    expect({ clustered, local: await managed(), errors }).toEqual({
      clustered: [['otel_logs', true]],
      local: [['otel_logs', false]],
      errors: {
        [LOGS_TABLES]: [
          '/resources/text/table/managed Resource "text": `managed` evaluates to "yes"; it must evaluate to `true` or `false`.',
        ],
      },
    });
  });

  it('evaluates `enabled` from the deployment settings, and an override literal replaces the expression', async () => {
    const TEMPLATES = '@frames/shared.templates.json';
    const OVERRIDES = '@frames/logs/more.resources.overrides.json';
    /** `false` on a cluster, and `true` without one. */
    const withoutCluster = {
      '@expr/case': {
        lookup: {
          from: {
            '@expr/get': {
              from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
              path: 'value',
            },
          },
          null: true,
          default: false,
        },
      },
    };
    const fixture = await fixtureWith({
      [TEMPLATES]: JSON.stringify({
        templates: { expressions: { without_cluster: { reference: withoutCluster } } },
      }),
      [LOGS_TABLES]: {
        resources: { otel_logs: { enabled: true, table: MANAGED } },
      } satisfies ResourcesFileDefinition,
      // A second managed entry of `otel_logs` on the frame `logs`, enabled without a cluster.
      [MORE_LOGS_TABLES]: {
        resources: {
          logs_again: {
            enabled: { '@expr/use': `${TEMPLATES}#without_cluster` },
            table: { ...MANAGED, name: 'otel_logs' },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = fixture.store({ resources: CHECKS });
    const read = async () => {
      const [listing, declarations, errors] = await Promise.all([
        store.listResources(),
        store.resourceDeclarations(),
        validationErrors(store),
      ]);
      return {
        enabled: Object.fromEntries(listing.entries.map(({ name, enabled }) => [name, enabled])),
        published: declarations.tableDeclarations.map(({ resource }) => resource).sort(),
        errors,
      };
    };
    const clustered = await read();
    await fixture.write(
      DEPLOYMENT_SETTINGS_PATH,
      JSON.stringify({ db: { clickhouse: { cluster: null } } }),
    );
    await flush();
    const local = await read();
    await fixture.write(
      OVERRIDES,
      JSON.stringify({
        resources: { logs_again: { enabled: false } },
      } satisfies ResourcesFileDefinitionOverride),
    );
    await flush();
    expect({ clustered, local, overridden: await read() }).toEqual({
      clustered: {
        enabled: { otel_logs: true, logs_again: false },
        published: [`${LOGS_TABLES}#otel_logs`],
        errors: {},
      },
      local: {
        enabled: { otel_logs: true, logs_again: true },
        published: [`${MORE_LOGS_TABLES}#logs_again`, `${LOGS_TABLES}#otel_logs`],
        errors: {
          [MORE_LOGS_TABLES]: [
            `/resources/logs_again/table/managed Resource "logs_again": ${LOGS_TABLES}#otel_logs also manages otel_logs. Set \`managed: false\` on every declaration of the table but one.`,
            `/resources/logs_again/table/name Resource "logs_again": ${LOGS_TABLES}#otel_logs also declares a table named "otel_logs" on frame "logs".`,
          ],
          [LOGS_TABLES]: [
            `/resources/otel_logs/table Resource "otel_logs": ${MORE_LOGS_TABLES}#logs_again also declares a table named "otel_logs" on frame "logs".`,
            `/resources/otel_logs/table/managed Resource "otel_logs": ${MORE_LOGS_TABLES}#logs_again also manages otel_logs. Set \`managed: false\` on every declaration of the table but one.`,
          ],
          logs: [
            `/ The name "otel_logs" is enabled in both ${MORE_LOGS_TABLES}#logs_again and ${LOGS_TABLES}#otel_logs. A frame enables one \`table\` or \`inline_view\` entry per name; disable the other entry.`,
          ],
        },
      },
      overridden: {
        enabled: { otel_logs: true, logs_again: false },
        published: [`${LOGS_TABLES}#otel_logs`],
        errors: {},
      },
    });
  });

  it('evaluates `retention` from the deployment settings, and checks the column of the evaluated retention', async () => {
    /** Thirty days after `column` on a cluster, and no retention without one. */
    const onCluster = (column: string): TableEntry['retention'] => ({
      '@expr/case': {
        lookup: {
          from: {
            '@expr/get': {
              from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
              path: 'value',
            },
          },
          null: null,
          default: { column, keep: '30d' },
        },
      },
    });
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: {
          otel_logs: { enabled: true, table: { ...MANAGED, retention: onCluster('Timestamp') } },
          expiring: {
            enabled: true,
            table: { managed: false, columns: COLUMNS, retention: onCluster('Expires') },
          },
        },
      } satisfies ResourcesFileDefinition,
      [DEPLOYMENT_SETTINGS_PATH]: JSON.stringify({ db: { clickhouse: { cluster: 'replicas' } } }),
    });
    const store = fixture.store({ resources: CHECKS });
    const retention = async () =>
      (await store.listResources()).entries.map(({ name, definition }) => [
        name,
        'table' in definition ? (definition.table.retention ?? null) : null,
      ]);
    const clustered = { retention: await retention(), errors: await validationErrors(store) };
    await fixture.write(
      DEPLOYMENT_SETTINGS_PATH,
      JSON.stringify({ db: { clickhouse: { cluster: null } } }),
    );
    await flush();
    expect({
      clustered,
      local: { retention: await retention(), errors: await validationErrors(store) },
    }).toEqual({
      clustered: {
        retention: [
          ['otel_logs', { column: 'Timestamp', keep: '30d' }],
          ['expiring', { column: 'Expires', keep: '30d' }],
        ],
        errors: {
          [LOGS_TABLES]: [
            '/resources/expiring/table/retention Resource "expiring": `retention` evaluates to the column "Expires", which `columns` does not declare.',
          ],
        },
      },
      local: {
        retention: [
          ['otel_logs', null],
          ['expiring', null],
        ],
        errors: {},
      },
    });
  });

  it('lists table entries with the kind `table`, and an override sets their fields', async () => {
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: {
          otel_logs: { enabled: true, table: { ...MANAGED, managed: false } },
          archived: {
            enabled: false,
            table: { name: 'otel_logs', database: 'archive', managed: false, columns: COLUMNS },
          },
        },
      } satisfies ResourcesFileDefinition,
      '@frames/logs/tables.resources.overrides.json': JSON.stringify({
        resources: { otel_logs: { table: { managed: true } } },
      } satisfies ResourcesFileDefinitionOverride),
    });
    const { entries, errors } = await fixture.store({ resources: CHECKS }).listResources();
    expect({
      entries: entries.map(({ ref, kind, table, enabled, async, importers, definition }) => ({
        ref,
        kind,
        table,
        enabled,
        async,
        importers,
        definition,
      })),
      errors: [...errors.keys()],
    }).toEqual({
      entries: [
        {
          ref: `${LOGS_TABLES}#otel_logs`,
          kind: 'table',
          table: 'otel_logs',
          enabled: true,
          async: false,
          importers: ['logs'],
          definition: { enabled: true, table: { ...MANAGED, name: 'otel_logs' } },
        },
        {
          ref: `${LOGS_TABLES}#archived`,
          kind: 'table',
          table: 'archive.otel_logs',
          enabled: false,
          async: false,
          importers: ['logs'],
          definition: {
            enabled: false,
            table: { name: 'otel_logs', database: 'archive', managed: false, columns: COLUMNS },
          },
        },
      ],
      errors: [],
    });
  });

  it('gives publication the enabled table entries of every file', async () => {
    const fixture = await fixtureWith({
      [LOGS_TABLES]: {
        resources: {
          otel_logs: { enabled: true, table: MANAGED },
          archived: {
            enabled: false,
            table: { name: 'otel_logs', database: 'archive', managed: false, columns: COLUMNS },
          },
        },
      } satisfies ResourcesFileDefinition,
      [COST_TABLES]: {
        resources: {
          logs_body: {
            enabled: true,
            table: { name: 'otel_logs', managed: false, columns: { Body: COLUMNS.Body } },
          },
        },
      } satisfies ResourcesFileDefinition,
    });
    const declarations = await fixture.store({ resources: CHECKS }).resourceDeclarations();
    expect({
      tables: declarations.tableDeclarations
        .map(({ resource, name, table }) => ({
          resource,
          name,
          managed: table.managed,
          columns: Object.keys(table.columns),
        }))
        .sort((a, b) => a.resource.localeCompare(b.resource)),
      errors: [...declarations.errors.keys()],
    }).toEqual({
      tables: [
        {
          resource: `${COST_TABLES}#logs_body`,
          name: 'otel_logs',
          managed: false,
          columns: ['Body'],
        },
        {
          resource: `${LOGS_TABLES}#otel_logs`,
          name: 'otel_logs',
          managed: true,
          columns: ['Timestamp', 'ServiceName', 'Body'],
        },
      ],
      errors: [],
    });
  });

  it('changes no view, resource declaration, or key of another entry, and has a key of its own', async () => {
    const column: ResourcesFileDefinition['resources'] = {
      body: { enabled: true, column: { table: 'logs', expression: 'Body', index: 'text' } },
    };
    const read = async (resources: ResourcesFileDefinition['resources']) => {
      const fixture = await fixtureWith({
        [LOGS_TABLES]: { resources } satisfies ResourcesFileDefinition,
      });
      const store = fixture.store({ resources: CHECKS });
      const [view, declarations, keys] = await Promise.all([
        store.getViewNode('logs'),
        store.resourceDeclarations(),
        store.listResourceKeys(ALL_CATALOG_FILES, null),
      ]);
      const logs = view.relations.get('logs')!;
      return {
        view: { table: logs.table, relation: logs.relation },
        declarations: Object.fromEntries(
          [...declarations.tables].map(([table, declared]) => [
            table,
            declared.map(({ name, resource }) => ({ name, resource })),
          ]),
        ),
        declarationErrors: [...declarations.errors.keys()],
        keys: keys.entries.map(({ ref, key }) => ({ ref, key })),
        keyErrors: [...keys.errors.keys()],
      };
    };
    const [without, declared, retained] = await Promise.all([
      read(column),
      read({ ...column, otel_logs: { enabled: true, table: MANAGED } }),
      read({
        ...column,
        otel_logs: {
          enabled: true,
          table: { ...MANAGED, retention: { column: 'Timestamp', keep: '30d' } },
        },
      }),
    ]);
    const tableKey = ({ keys }: typeof declared) =>
      keys.find(({ ref }) => ref === `${LOGS_TABLES}#otel_logs`)?.key;
    expect({
      declared,
      refs: without.keys.map(({ ref }) => ref),
      physical: Object.keys(without.declarations),
      changed: tableKey(retained) !== tableKey(declared),
    }).toEqual({
      declared: {
        ...without,
        keys: [...without.keys, { ref: `${LOGS_TABLES}#otel_logs`, key: tableKey(declared) }],
      },
      refs: [`${LOGS_TABLES}#body`],
      physical: ['otel_logs'],
      changed: true,
    });
  });
});
