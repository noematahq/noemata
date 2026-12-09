import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { testColumnCodec, testColumnType, testIndexType } from '../testing/column_type.ts';
import { testProjectionItem } from '../testing/projection_item.ts';
import type { ResourceChecks } from '../db/resources/check_resources.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { passThroughViewDialect } from '../testing/test_view_dialect.ts';
import { FrameValidationError } from './frame_store_errors.ts';
import type { FrameStore } from './frame_store.ts';
import { resolveAffectedTargets } from './frame_dependency_graph.ts';

/** Flushes enough macrotasks for the store to process a file change. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const LOGS_TABLE = { table: { from: 'otel_logs', timestamp: 'Timestamp' } };

/** The `metrics` frame's view: the metric sums and, for cross-table checks, the logs. */
const METRICS: FrameDefinition = {
  view: {
    tables: {
      sums: {
        timeseries: {
          from: 'otel_metrics_sum',
          timestamp: 'TimeUnix',
          identity: ['ServiceName', 'Attributes'],
          with: {
            ServiceName: 'ServiceName',
            ServiceNamespace: "ResourceAttributes['service.namespace']",
            Errors: 'countIf(Value > 0)',
            ErrorShare: 'Errors / count()',
            Requests: { counter: { value: 'Value', temporality: 'delta' } },
          },
        },
      },
      logs: LOGS_TABLE,
    },
  },
};

const LOGS: FrameDefinition = { view: { tables: { logs: LOGS_TABLE } } };

/** ClickHouse's dialect, with a driver that can install everything but rollups. */
const CHECKS: ResourceChecks = {
  deployment: 'noemata',
  dialect: passThroughViewDialect(clickhouseDialect),
  projectionItem: testProjectionItem(clickhouseDialect),
  columnType: testColumnType,
  columnCodec: testColumnCodec,
  indexType: testIndexType,
  supports: (declaration) =>
    'rollup' in declaration.resource
      ? { ok: false, reason: 'rollups are not installable.' }
      : { ok: true },
};

async function storeWith(
  files: Record<string, ResourcesFileDefinition | string>,
  checks: ResourceChecks | null = CHECKS,
): Promise<FrameStore> {
  const fixture = await createFrameFixture({
    '@frames/metrics/index.frame.json': METRICS,
    '@frames/logs/index.frame.json': LOGS,
    ...files,
  });
  return fixture.store(checks === null ? {} : { resources: checks });
}

/**
 * The issues of `errors` as `[kind, pointer, message]`, and every other error
 * as `[class name, message]`.
 */
function serializeErrors(errors: readonly Error[]): string[][] {
  return errors.flatMap((error) =>
    FrameValidationError.is(error)
      ? error.issues.map((issue) => [issue.kind, issue.pointer, issue.message])
      : [[error.name, error.message]],
  );
}

/** Groups `validateAll` errors and warnings by path as `pointer message` lines. */
async function serializeValidation(store: FrameStore) {
  const { diagnostics } = await store.validateAll();
  return {
    errors: serializeDiagnosticsById(diagnostics.errors),
    warnings: serializeDiagnosticsById(diagnostics.warnings),
  };
}

/** Serializes declarations by name and errors by file path. */
async function serializeDeclarations(store: FrameStore) {
  const { tables, errors } = await store.resourceDeclarations();
  return {
    declarations: Object.fromEntries(
      [...tables.values()]
        .flat()
        .map(({ name, table, async, resource }) => [name, [table, async, resource]]),
    ),
    errors: Object.fromEntries([...errors].map(([path, list]) => [path, serializeErrors(list)])),
  };
}

describe('FrameStore resources files', () => {
  it('validates resources against the host frame and reports unsupported resources', async () => {
    const store = await storeWith({
      '@frames/metrics/otel.resources.json': {
        resources: {
          namespace: {
            enabled: true,
            column: {
              table: 'sums',
              expression: "ResourceAttributes['service.namespace']",
              index: 'bloom_filter',
            },
          },
          by_namespace: {
            enabled: true,
            projection: {
              table: 'sums',
              order_by: ["ResourceAttributes['service.namespace']", 'TimeUnix'],
            },
          },
          by_service: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: [
                'ServiceName',
                { as: { namespace: "ResourceAttributes['service.namespace']" } },
                'ServiceNamespace',
              ],
              measures: ['Requests', 'Errors', 'ErrorShare'],
              variants: {
                '1m': { grain: '1m', retention: '30d' },
                '1h': { grain: '1h', retention: '400d' },
              },
            },
          },
        },
      },
    });
    expect((await store.validateAll()).ok).toBe(false);
    expect(await serializeValidation(store)).toMatchSnapshot();
  });

  it('reports every reference and expression error of a file', async () => {
    const store = await storeWith({
      '@frames/metrics/broken.resources.json': {
        resources: {
          no_alias: { enabled: true, column: { table: 'gauges', expression: 'Body' } },
          unparsed: {
            enabled: true,
            column: { table: 'sums', expression: "ResourceAttributes['k8s" },
          },
          aggregate: { enabled: true, column: { table: 'sums', expression: 'count()' } },
          qualified: { enabled: true, column: { table: 'sums', expression: 'sums.Body' } },
          reads_measure: { enabled: true, column: { table: 'sums', expression: 'Errors + 1' } },
          namespace: {
            enabled: true,
            column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
          },
          namespace_again: {
            enabled: true,
            column: {
              table: 'sums',
              expression: "arrayElement(ResourceAttributes, 'service.namespace')",
            },
          },
          log_body: { enabled: true, column: { table: 'logs', expression: 'lower(Body)' } },
          bare_column: { enabled: true, column: { table: 'sums', expression: 'ServiceName' } },
          index_on_measure: {
            enabled: true,
            column: { table: 'sums', expression: 'Requests', index: 'minmax' },
          },
          other_table: { enabled: true, projection: { table: 'sums', order_by: ['lower(Body)'] } },
          by_row: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: ['Errors'],
              measures: ['ServiceNamespace', 'Missing'],
              variants: { '1m': { grain: '1m' } },
            },
          },
          same_grain: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: ['ServiceName'],
              measures: ['Requests'],
              variants: { fine: { grain: '1m' }, minute: { grain: '1m', retention: '90d' } },
            },
          },
          off_ladder: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: ['ServiceName'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' }, '90s': { grain: '90s' } },
            },
          },
          filtered_by_measure: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: [],
              measures: ['Requests'],
              where: 'Errors > 0',
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      },
    });
    expect(await serializeValidation(store)).toMatchSnapshot();
  });

  it('accepts rollup dimensions and measures defined under as, and reports the ones it cannot store', async () => {
    const supported: ResourceChecks = {
      deployment: 'noemata',
      dialect: passThroughViewDialect(clickhouseDialect),
      supports: () => ({ ok: true }),
      projectionItem: testProjectionItem(clickhouseDialect),
      columnType: testColumnType,
      columnCodec: testColumnCodec,
      indexType: testIndexType,
    };
    const variants = { '1m': { grain: '1m' } };
    const store = await storeWith(
      {
        '@frames/metrics/otel.resources.json': {
          resources: {
            accepted: {
              enabled: true,
              rollup: {
                from: 'sums',
                dimensions: ['ServiceName', { as: { Failed: 'Value > 0' } }],
                measures: ['Errors', { as: { Total: 'count()', Peak: 'max(Value)' } }],
                variants,
              },
            },
            rejected: {
              enabled: true,
              rollup: {
                from: 'sums',
                dimensions: [{ as: { Counted: 'count()', ServiceNamespace: 'ServiceName' } }],
                measures: [
                  { as: { Raw: 'Value + 1', Twice: 'count()', Broken: 'count(' } },
                  { as: { Twice: 'sum(Value)' } },
                ],
                variants,
              },
            },
          },
        },
      },
      supported,
    );

    expect(await serializeValidation(store)).toMatchSnapshot();
    const { declarations } = await serializeDeclarations(store);
    expect(declarations['@frames/metrics/otel.resources.json#accepted/1m']).toEqual([
      'metrics#sums',
      false,
      {
        rollup: {
          grain: '1m',
          dimensions: ['ServiceName', { as: { Failed: 'Value > 0' } }],
          measures: ['Errors', { as: { Total: 'count()', Peak: 'max(Value)' } }],
        },
      },
    ]);
  });

  it('checks names alone when the store has no database checks', async () => {
    const store = await storeWith(
      {
        '@frames/metrics/otel.resources.json': {
          resources: {
            aggregate: { enabled: true, column: { table: 'sums', expression: 'count()' } },
            by_measure: { enabled: true, projection: { table: 'sums', order_by: ['Requests'] } },
          },
        },
      },
      null,
    );
    expect(await serializeValidation(store)).toMatchSnapshot();
  });

  it('rejects local resources files, duplicate keys, and files without a frame host', async () => {
    const entry = `{ "enabled": true, "column": { "table": "sums", "expression": "lower(ServiceName)" } }`;
    const store = await storeWith({
      '@frames/metrics/.local/mine.resources.json': { resources: {} },
      '@frames/metrics/twice.resources.json': `{ "resources": { "a": ${entry}, "a": ${entry} } }`,
      '@frames/unhosted.resources.json': {
        resources: {
          body: { enabled: true, column: { table: 'logs', expression: 'lower(Body)' } },
        },
      },
    });
    expect(await serializeValidation(store)).toMatchSnapshot();
  });

  it('groups the declarations of every shared file by physical table, with qualified names', async () => {
    const store = await storeWith({
      '@frames/metrics/a.resources.json': {
        resources: {
          namespace: {
            enabled: true,
            column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
          },
          by_namespace: {
            enabled: true,
            projection: {
              table: 'sums',
              async: true,
              order_by: ["ResourceAttributes['service.namespace']", 'TimeUnix'],
            },
          },
          missing: { enabled: true, column: { table: 'gauges', expression: 'Body' } },
        },
      },
      '@frames/logs/b.resources.json': {
        resources: {
          body: {
            enabled: true,
            column: { table: 'logs', expression: 'lower(Body)', index: 'text' },
          },
          by_body: {
            enabled: true,
            projection: { table: 'logs', order_by: ['lower(Body)', 'Timestamp'] },
          },
        },
      },
      '@frames/logs/c.resources.json': '{ "resources": [] }',
      '@frames/logs/.local/d.resources.json': { resources: {} },
    });
    const { tables, views, errors } = await store.resourceDeclarations();
    expect({
      tables: Object.fromEntries(tables),
      views: Object.fromEntries([...views].map(([ref, view]) => [ref, view.physical])),
      errors: Object.fromEntries(
        [...errors].map(([path, list]) => [path, list.map((e) => e.name)]),
      ),
    }).toMatchSnapshot();
  });

  it('revalidates a resources file when its hosting frame or a template it uses, directly or through another template, changes', async () => {
    const store = await storeWith({
      '@frames/logs/a.resources.json': {
        resources: {
          body: { enabled: true, column: { table: 'logs', expression: 'lower(Body)' } },
          shared: {
            enabled: true,
            use: '@frames/shared/logs.templates.json#/resource/body_filter',
          },
        },
      },
      '@frames/shared/logs.templates.json': JSON.stringify({
        templates: {
          resources: {
            body_filter: {
              reference: {
                filter: {
                  enabled: true,
                  column: {
                    table: 'logs',
                    expression: { '@expr/use': '@frames/shared/values.templates.json#/expr/body' },
                    index: 'text',
                  },
                },
              },
            },
          },
        },
      }),
      '@frames/shared/values.templates.json': JSON.stringify({
        templates: { expressions: { body: { reference: { '@expr/literal': 'Body' } } } },
      }),
    });
    const affected = async (path: string) =>
      [...(await resolveAffectedTargets(store, [path])).paths].sort();
    expect({
      logs: await affected('@frames/logs/index.frame.json'),
      metrics: await affected('@frames/metrics/index.frame.json'),
      templates: await affected('@frames/shared/logs.templates.json'),
      values: await affected('@frames/shared/values.templates.json'),
      file: await affected('@frames/logs/a.resources.json'),
    }).toEqual({
      logs: ['@frames/logs/a.resources.json', '@frames/logs/index.frame.json'],
      metrics: ['@frames/metrics/index.frame.json'],
      templates: ['@frames/logs/a.resources.json', '@frames/shared/logs.templates.json'],
      values: ['@frames/logs/a.resources.json', '@frames/shared/values.templates.json'],
      // The hosting frame's view reads the inline views of the file.
      file: ['@frames/logs/a.resources.json', '@frames/logs/index.frame.json'],
    });
  });
});

describe('FrameStore resource templates', () => {
  /** Keep the fixture as JSON text to include schema defaults omitted from template types. */
  const TEMPLATES = JSON.stringify({
    templates: {
      expressions: {
        hourly: { reference: { '@expr/literal': { '1h': { grain: '1h' } } } },
        // Valid as an expression template; resources do not accept `@expr/state`.
        stateful_variants: { reference: { '@expr/state': '1m' } },
      },
      resources: {
        stateful: {
          reference: {
            rollup: {
              from: 'sums',
              dimensions: [],
              measures: ['Requests'],
              variants: { '@expr/use': '#/expr/stateful_variants' },
            },
          },
        },
        hourly_red: {
          reference: {
            rollup: {
              from: 'sums',
              dimensions: ['ServiceName'],
              measures: ['Requests'],
              variants: { '@expr/use': '#/expr/hourly' },
            },
          },
        },
        service_red: {
          partial: {
            parameters: {
              type: 'object',
              properties: {
                variants: { type: 'object', default: { '1m': { grain: '1m', retention: '30d' } } },
              },
              additionalProperties: false,
            },
            template: {
              rollup: {
                from: 'sums',
                dimensions: [
                  'ServiceName',
                  { as: { namespace: "ResourceAttributes['service.namespace']" } },
                ],
                measures: ['Requests', 'Errors'],
                variants: { '@expr/get_context': 'variants' },
              },
            },
          },
        },
      },
    },
  });

  /** A template whose variants read data, which resources do not accept. */
  const QUERIED = JSON.stringify({
    templates: {
      resources: {
        queried: {
          reference: {
            rollup: {
              from: 'sums',
              dimensions: [],
              measures: ['Requests'],
              variants: { '@expr/query': { from: 'sums', select: ['ServiceName'] } },
            },
          },
        },
      },
    },
  });

  it('declares a used template under the entry key after evaluating its parameters and expressions', async () => {
    const store = await storeWith({
      '@frames/metrics/templates.templates.json': TEMPLATES,
      '@frames/metrics/acceleration.resources.json': {
        resources: {
          namespace: {
            enabled: true,
            column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
          },
          red: {
            enabled: true,
            use: {
              ref: './templates.templates.json#/resource/service_red',
              params: {
                variants: { '1m': { grain: '1m', retention: '90d' }, '1h': { grain: '1h' } },
              },
              async: true,
            },
          },
          red_default: { enabled: true, use: { ref: './templates.templates.json#service_red' } },
          hourly: { enabled: true, use: './templates.templates.json#hourly_red' },
          kept: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: [],
              measures: ['Requests'],
              variants: { '@expr/literal': { '1m': { grain: '1m', retention: '400d' } } },
            },
          },
        },
      },
    });
    expect(await serializeDeclarations(store)).toMatchSnapshot();
  });

  it('reports unresolved templates and unsupported resource expressions', async () => {
    const store = await storeWith({
      '@frames/metrics/templates.templates.json': TEMPLATES,
      '@frames/metrics/queried.templates.json': QUERIED,
      '@frames/metrics/acceleration.resources.json': {
        resources: {
          unknown: { enabled: true, use: './templates.templates.json#/resource/nothing' },
          shorthand: { enabled: true, use: './templates.templates.json#/resource/service_red' },
          bad_params: {
            enabled: true,
            use: {
              ref: './templates.templates.json#/resource/service_red',
              params: { variants: 30 },
            },
          },
          queried: { enabled: true, use: './queried.templates.json#/resource/queried' },
          stateful: { enabled: true, use: './templates.templates.json#/resource/stateful' },
        },
      },
    });
    expect(await serializeValidation(store)).toMatchSnapshot();
  });
});

describe('FrameStore templates in resources files', () => {
  const RED = {
    rollup: { grain: '1h', dimensions: ['ServiceName'], measures: ['Requests'] },
  };

  it('resolves templates from resources files and their overrides', async () => {
    const store = await storeWith({
      '@frames/metrics/hourly.templates.json': JSON.stringify({
        templates: {
          expressions: { hourly: { reference: { '@expr/literal': { '1h': { grain: '1h' } } } } },
        },
      }),
      '@frames/metrics/own.resources.json': {
        templates: {
          resources: {
            red: {
              reference: {
                rollup: {
                  from: 'sums',
                  dimensions: ['ServiceName'],
                  measures: ['Requests'],
                  variants: { '@expr/use': './hourly.templates.json#/expr/hourly' },
                },
              },
            },
          },
        },
        resources: { hourly: { enabled: true, use: '#/resource/red' } },
      },
      '@frames/metrics/own.resources.overrides.json': JSON.stringify({
        templates: {
          resources: {
            pod: {
              reference: {
                column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
              },
            },
          },
        },
        resources: { pod: { enabled: true, use: '#/resource/pod' } },
      }),
      '@frames/metrics/other.resources.json': {
        resources: { shared: { enabled: true, use: './own.resources.json#/resource/red' } },
      },
    });
    expect(await serializeDeclarations(store)).toEqual({
      declarations: {
        '@frames/metrics/own.resources.json#hourly/1h': ['metrics#sums', false, RED],
        '@frames/metrics/own.resources.json#pod': [
          'metrics#logs',
          false,
          { column: { expression: "ResourceAttributes['k8s.pod.name']" } },
        ],
      },
      errors: {
        '@frames/metrics/other.resources.json': [
          [
            'TemplateVisibilityError',
            'Templates in "@frames/metrics/own.resources.json" are private to that file. Move shared templates into a *.templates.json file.',
          ],
        ],
      },
    });
  });

  it('does not treat private resources files as shared template providers', async () => {
    const store = await storeWith({
      '@frames/metrics/own.resources.json': { resources: {} },
      '@frames/metrics/other.resources.json': {
        resources: { shared: { enabled: true, use: './own.resources.json#/resource/red' } },
      },
    });
    expect(
      [
        ...(await resolveAffectedTargets(store, ['@frames/metrics/own.resources.json'])).paths,
      ].sort(),
      // The hosting frame and its other resources file follow from the frame's
      // inline views; no template of `own.resources.json` reaches `other`.
    ).toEqual([
      '@frames/metrics/index.frame.json',
      '@frames/metrics/other.resources.json',
      '@frames/metrics/own.resources.json',
    ]);
  });
});

describe('FrameStore resources overrides', () => {
  const BASE: ResourcesFileDefinition = {
    resources: {
      red: {
        enabled: true,
        rollup: {
          from: 'sums',
          dimensions: ['ServiceName'],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  };
  const TEMPLATES = JSON.stringify({
    templates: {
      resources: {
        pod: {
          reference: {
            column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
          },
        },
      },
    },
  });

  it('merges a committed override into the resources file beside it', async () => {
    const store = await storeWith({
      '@frames/metrics/templates.templates.json': TEMPLATES,
      '@frames/metrics/acceleration.resources.json': BASE,
      '@frames/metrics/acceleration.resources.overrides.json': JSON.stringify({
        resources: {
          red: { enabled: true, rollup: { variants: { '1m': { grain: '1m', retention: '90d' } } } },
          pod: { enabled: true, use: './templates.templates.json#/resource/pod' },
        },
      }),
    });
    expect(await serializeDeclarations(store)).toEqual({
      declarations: {
        '@frames/metrics/acceleration.resources.json#red/1m': [
          'metrics#sums',
          false,
          {
            rollup: {
              grain: '1m',
              dimensions: ['ServiceName'],
              measures: ['Requests'],
              retention: '90d',
            },
          },
        ],
        '@frames/metrics/acceleration.resources.json#pod': [
          'metrics#logs',
          false,
          { column: { expression: "ResourceAttributes['k8s.pod.name']" } },
        ],
      },
      errors: {},
    });
  });

  it('lists the definition of each entry after its template and override apply', async () => {
    const store = await storeWith({
      '@frames/metrics/templates.templates.json': TEMPLATES,
      '@frames/metrics/acceleration.resources.json': BASE,
      '@frames/metrics/acceleration.resources.overrides.json': JSON.stringify({
        resources: {
          red: {
            enabled: false,
            rollup: { variants: { '1m': { grain: '1m', retention: '90d' } } },
          },
          pod: { enabled: true, use: './templates.templates.json#/resource/pod' },
        },
      }),
    });
    const { entries } = await store.listResources();
    expect(Object.fromEntries(entries.map((entry) => [entry.name, entry.definition]))).toEqual({
      red: {
        enabled: false,
        rollup: {
          from: 'sums',
          dimensions: ['ServiceName'],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m', retention: '90d' } },
        },
      },
      pod: {
        enabled: true,
        column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
      },
    });
  });

  it('reports missing base files and invalid resource overrides', async () => {
    const store = await storeWith({
      '@frames/metrics/orphan.resources.overrides.json': JSON.stringify({ resources: {} }),
      '@frames/metrics/acceleration.resources.json': BASE,
      '@frames/metrics/acceleration.resources.overrides.json': JSON.stringify({
        resources: { red: { enabled: true, rollup: { variants: 5 } } },
      }),
    });
    expect((await serializeValidation(store)).errors).toEqual({
      '@frames/metrics/orphan.resources.overrides.json': [
        expect.stringMatching(/^- .*@frames\/metrics\/orphan\.resources\.json/),
      ],
      '@frames/metrics/acceleration.resources.json': [
        '/resources/red/rollup/variants Instance type "number" is invalid. Expected "object".',
      ],
    });
  });

  it('revalidates the resources file when its override changes', async () => {
    const store = await storeWith({
      '@frames/metrics/acceleration.resources.json': BASE,
      '@frames/metrics/acceleration.resources.overrides.json': JSON.stringify({ resources: {} }),
    });
    expect([
      ...(
        await resolveAffectedTargets(store, [
          '@frames/metrics/acceleration.resources.overrides.json',
        ])
      ).paths,
    ]).toEqual(['@frames/metrics/acceleration.resources.json', '@frames/metrics/index.frame.json']);
  });
});

describe('FrameStore resources on frame routes', () => {
  async function servicesStore(): Promise<FrameStore> {
    const body = {
      resources: {
        body: { enabled: true, column: { table: 'logs', expression: 'lower(Body)' } },
      },
    };
    return storeWith({
      '@frames/services/index.frame.json': JSON.stringify({
        scope: { where: "Tier = 'backend'" },
        ...LOGS,
      }),
      '@frames/services/{ServiceName}/index.frame.json': JSON.stringify({
        scope: { params: { ServiceName: 'service_name' } },
        ...LOGS,
      }),
      // The override inherits ServiceName from the matched route.
      '@frames/services/redis/index.frame.json': JSON.stringify(LOGS),
      '@frames/other/index.frame.json': JSON.stringify(LOGS),
      '@frames/services/all.resources.json': body,
      '@frames/services/redis/redis.resources.json': body,
      '@frames/services/checkout/checkout.resources.json': body,
      '@frames/services/{ServiceName}/each.resources.json': body,
    });
  }

  it("uses the scoped view of the file's frame and rejects unbound route parameters", async () => {
    const store = await servicesStore();
    const { views, errors } = await store.resourceDeclarations();
    const scoped = (service: string) => `service_name = '${service}' AND Tier = 'backend'`;
    expect({
      views: Object.fromEntries(
        [...views].map(([ref, { table }]) => [
          ref,
          {
            where: table.where === undefined ? null : clickhouseDialect.render(table.where).sql,
            values: table.values,
          },
        ]),
      ),
      errors: [...errors].flatMap(([, list]) => serializeErrors(list)),
    }).toEqual({
      views: {
        'services#logs': { where: "Tier = 'backend'", values: { _host_frame_id: 'services' } },
        'services/redis#logs': {
          where: scoped('redis'),
          values: { ServiceName: 'redis', _host_frame_id: 'services/redis' },
        },
        'services/checkout#logs': {
          where: scoped('checkout'),
          values: { ServiceName: 'checkout', _host_frame_id: 'services/checkout' },
        },
      },
      errors: [
        [
          'ResourcesFileHostError',
          'Resources file "@frames/services/{ServiceName}/each.resources.json" cannot resolve its table aliases: the route "services/{ServiceName}" has no value for {ServiceName}. Move the file under a concrete route, such as `services/checkout`.',
        ],
      ],
    });
  });

  it('revalidates when a scope frame or matching override changes', async () => {
    const store = await servicesStore();
    const affected = async (changed: string) =>
      (await resolveAffectedTargets(store, [changed])).paths.has(
        '@frames/services/checkout/checkout.resources.json',
      );
    expect({
      scopeChain: await affected('@frames/services/index.frame.json'),
      override: await affected('@frames/services/checkout/index.frame.json'),
      unrelated: await affected('@frames/other/index.frame.json'),
    }).toEqual({ scopeChain: true, override: true, unrelated: false });
  });
});

describe('listResources', () => {
  it('lists enabled and disabled entries with their kind, table alias and host frame, and reports files that fail', async () => {
    const store = await storeWith({
      '@frames/logs/acceleration.resources.json': {
        resources: {
          pod_name: {
            enabled: true,
            column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
          },
          by_pod: {
            enabled: false,
            projection: { table: 'logs', order_by: ['pod_name'], async: true },
          },
        },
      },
      '@frames/metrics/acceleration.resources.json': {
        resources: {
          errors: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: ['ServiceName'],
              measures: ['Errors'],
              variants: { '1m': { grain: '1m' } },
            },
          },
          missing: { enabled: true, use: './absent.templates.json#missing' },
        },
      },
      '@frames/orphan.resources.json': { resources: {} },
    });

    const { entries, errors } = await store.listResources();

    expect({
      entries,
      errors: Object.fromEntries(
        [...errors].map(([path, list]) => [path, list.map((error) => error.constructor.name)]),
      ),
    }).toEqual({
      entries: [
        {
          ref: '@frames/logs/acceleration.resources.json#pod_name',
          name: 'pod_name',
          path: '@frames/logs/acceleration.resources.json',
          fileFrame: {
            frameDocumentId: 'logs',
            routeId: 'logs',
            matchedPath: 'logs',
            frameId: 'logs',
          },
          local: false,
          kind: 'column',
          table: 'logs',
          enabled: true,
          async: false,
          importers: ['logs'],
          definition: {
            enabled: true,
            column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
          },
        },
        {
          ref: '@frames/logs/acceleration.resources.json#by_pod',
          name: 'by_pod',
          path: '@frames/logs/acceleration.resources.json',
          fileFrame: {
            frameDocumentId: 'logs',
            routeId: 'logs',
            matchedPath: 'logs',
            frameId: 'logs',
          },
          local: false,
          kind: 'projection',
          table: 'logs',
          enabled: false,
          async: true,
          importers: ['logs'],
          definition: {
            enabled: false,
            projection: { table: 'logs', order_by: ['pod_name'], async: true },
          },
        },
        {
          ref: '@frames/metrics/acceleration.resources.json#errors',
          name: 'errors',
          path: '@frames/metrics/acceleration.resources.json',
          fileFrame: {
            frameDocumentId: 'metrics',
            routeId: 'metrics',
            matchedPath: 'metrics',
            frameId: 'metrics',
          },
          local: false,
          kind: 'rollup',
          table: 'sums',
          enabled: true,
          async: false,
          importers: ['metrics'],
          definition: {
            enabled: true,
            rollup: {
              from: 'sums',
              dimensions: ['ServiceName'],
              measures: ['Errors'],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      ],
      errors: {
        '@frames/metrics/acceleration.resources.json': ['CatalogEntryError'],
        '@frames/orphan.resources.json': ['ResourcesFileHostError'],
      },
    });
  });

  it('resolves a file again when a template it uses appears or changes', async () => {
    const template = (table: string) => ({
      templates: {
        resources: { body: { reference: { column: { table, expression: 'lower(Body)' } } } },
      },
    });
    const fixture = await createFrameFixture({
      '@frames/metrics/index.frame.json': METRICS,
      '@frames/metrics/acceleration.resources.json': {
        resources: { body: { enabled: true, use: './shared.templates.json#body' } },
      },
    });
    const store = fixture.store({ resources: CHECKS });
    const listing = async () => {
      const { entries, errors } = await store.listResources();
      return { tables: entries.map((entry) => entry.table), errors: [...errors.keys()] };
    };

    expect(await listing()).toEqual({
      tables: [],
      errors: ['@frames/metrics/acceleration.resources.json'],
    });

    await fixture.write('@frames/metrics/shared.templates.json', template('logs'));
    await flush();
    expect(await listing()).toEqual({ tables: ['logs'], errors: [] });

    await fixture.write('@frames/metrics/shared.templates.json', template('sums'));
    await flush();
    expect(await listing()).toEqual({ tables: ['sums'], errors: [] });
  });
});

describe('FrameStore disabled resources', () => {
  const POD = { column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" } };
  const BY_POD = {
    projection: { table: 'logs', order_by: ["ResourceAttributes['k8s.pod.name']", 'Timestamp'] },
  };
  const PATH = '@frames/logs/acceleration.resources.json';

  it('declares only enabled entries, and an override enables a disabled entry', async () => {
    const files = {
      [PATH]: {
        resources: {
          pod_name: { enabled: false, ...POD },
          by_pod: { enabled: false, ...BY_POD },
          body: { enabled: true, column: { table: 'logs', expression: 'lower(Body)' } },
        },
      },
    };
    const declared = async (store: FrameStore) =>
      [...(await store.resourceDeclarations()).tables.values()]
        .flat()
        .map((declaration) => declaration.name);

    expect({
      base: await declared(await storeWith(files)),
      validation: await serializeValidation(await storeWith(files)),
      overridden: await declared(
        await storeWith({
          ...files,
          '@frames/logs/acceleration.resources.overrides.json': JSON.stringify({
            resources: { pod_name: { enabled: true }, by_pod: { enabled: true } },
          }),
        }),
      ),
    }).toEqual({
      base: [`${PATH}#body`],
      validation: { errors: {}, warnings: {} },
      overridden: [`${PATH}#pod_name`, `${PATH}#by_pod`, `${PATH}#body`],
    });
  });

  it('refuses an enabled projection whose item only a disabled column entry stores', async () => {
    const store = await storeWith({
      [PATH]: {
        resources: {
          pod_name: { enabled: false, ...POD },
          by_pod: { enabled: true, ...BY_POD },
        },
      },
    });
    expect((await serializeValidation(store)).errors).toEqual({
      [PATH]: [
        '/resources/by_pod/projection/order_by/0 Resource "by_pod": no enabled column resource stores `ResourceAttributes[\'k8s.pod.name\']` on view table logs#logs or a table it imports or derives from. Declare a column resource with "expression": "ResourceAttributes[\'k8s.pod.name\']" bound to one of those tables.',
      ],
    });
  });
});
