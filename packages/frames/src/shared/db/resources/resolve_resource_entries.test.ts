import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { parseTemplateRef } from '../../templates/template_ref.ts';
import { contextDocument } from '../../templates/template_registry.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { templatesDocumentKind } from '../../templates/templates_document_kind.ts';
import { resourcesDocumentKind } from './resources_document_kind.ts';
import { resolveResourceEntries } from './resolve_resource_entries.ts';

it.for([{ validate: true }, { validate: false }])(
  'evaluates authored and shared resource expressions (validate: $validate)',
  async ({ validate }) => {
    const library = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: {
          expressions: { body: { reference: { '@expr/literal': 'Body' } } },
          resources: {
            body: {
              reference: { column: { table: 'logs', expression: { '@expr/use': '#body' } } },
            },
          },
        },
      }),
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );
    const document = MergedDocument.fromText(
      resourcesDocumentKind,
      JSON.stringify({
        resources: {
          body: { enabled: true, use: `${library.path}#body` },
          authored: {
            enabled: true,
            column: { table: 'logs', expression: { '@expr/literal': 'Body' } },
          },
        },
      }),
      { path: '@frames/logs.resources.json', cached: testInterning.cached },
    );
    expect(
      await resolveResourceEntries(
        document,
        [contextDocument(library.path, library.definition.templates, library)],
        { validate, settings: null },
      ),
    ).toEqual({
      entries: [
        {
          key: 'body',
          pointer: '/resources/body/use',
          authored: false,
          table: 'logs',
          enabled: true,
          async: false,
          resource: { column: { expression: 'Body' } },
        },
        {
          key: 'authored',
          pointer: '/resources/authored/column',
          authored: true,
          table: 'logs',
          enabled: true,
          async: false,
          resource: { column: { expression: 'Body' } },
        },
      ],
      inlineViews: [],
      tableDeclarations: [],
      issues: [],
    });
  },
);

it('returns table entries, disabled ones included, with `managed` evaluated', async () => {
  const columns = { Timestamp: { type: 'DateTime64(9)' } };
  const literal = (value: unknown) => ({ '@expr/literal': value });
  const document = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        otel_logs: { enabled: true, table: { managed: false, columns } },
        events: {
          enabled: false,
          table: {
            name: 'events_v2',
            database: 'analytics',
            managed: literal(true),
            columns,
            engine: { merge_tree: {} },
            order_by: ['Timestamp'],
          },
        },
        declared: {
          enabled: true,
          table: {
            managed: {
              '@expr/case': {
                lookup: { from: literal('reader'), cases: { owner: true }, default: false },
              },
            },
            columns,
          },
        },
        text: { enabled: true, table: { managed: literal('yes'), columns } },
        unsupported: { enabled: true, table: { managed: { '@expr/timerange': {} }, columns } },
        body: { enabled: true, column: { table: 'logs', expression: 'Body' } },
      },
    }),
    { path: '@frames/logs/tables.resources.json', cached: testInterning.cached },
  );
  const { entries, tableDeclarations, issues } = await resolveResourceEntries(document, [], {
    validate: true,
    settings: null,
  });
  expect({
    entries: entries.map(({ key }) => key),
    tableDeclarations,
    issues: issues.map(({ kind, pointer, message }) => `${kind} ${pointer}: ${message}`),
  }).toEqual({
    entries: ['body'],
    tableDeclarations: [
      {
        key: 'otel_logs',
        pointer: '/resources/otel_logs/table',
        name: 'otel_logs',
        enabled: true,
        table: { managed: false, columns },
        retentionEvaluated: false,
      },
      {
        key: 'events',
        pointer: '/resources/events/table',
        name: 'events_v2',
        enabled: false,
        table: {
          name: 'events_v2',
          database: 'analytics',
          managed: true,
          columns,
          engine: { merge_tree: {} },
          order_by: ['Timestamp'],
        },
        retentionEvaluated: false,
      },
      {
        key: 'declared',
        pointer: '/resources/declared/table',
        name: 'declared',
        enabled: true,
        table: { managed: false, columns },
        retentionEvaluated: false,
      },
    ],
    issues: [
      'resource_template /resources/text/table/managed: Resource "text": `managed` evaluates to "yes"; it must evaluate to `true` or `false`.',
      'resource_template /resources/unsupported/table/managed: Resource "unsupported": Expression "@expr/timerange" is not allowed in resources. Allowed expressions: @expr/case, @expr/concat, @expr/from_settings, @expr/get, @expr/get_context, @expr/handlebars, @expr/json_parse, @expr/literal, @expr/merge_map, @expr/object, @expr/struct/query, @expr/spread, @expr/use.',
    ],
  });
});

it('evaluates the `retention` of a table entry, and reports a value that is not a retention', async () => {
  const columns = { Timestamp: { type: 'DateTime64(9)' } };
  const literal = (value: unknown) => ({ '@expr/literal': value });
  const retention = { column: 'Timestamp', keep: '30d' };
  const week = { column: 'Timestamp', keep: '7d' };
  /** A week on the cluster `replicas`, no retention without a cluster, and `retention` on any other cluster. */
  const byCluster = {
    '@expr/case': {
      lookup: {
        from: {
          '@expr/get': {
            from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
            path: 'value',
          },
        },
        cases: { replicas: week },
        null: null,
        default: retention,
      },
    },
  };
  const entry = (value: unknown) => ({
    enabled: true,
    table: { managed: false, columns, retention: value },
  });
  const document = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        authored: entry(retention),
        expressed: entry(literal(retention)),
        none: entry(literal(null)),
        by_cluster: entry(byCluster),
        text: entry(literal('30d')),
        partial: entry(literal({ column: 'Timestamp', keep: '30 days' })),
        unsupported: entry({ '@expr/timerange': {} }),
      },
    }),
    { path: '@frames/logs/tables.resources.json', cached: testInterning.cached },
  );
  const resolve = async (cluster: string | null) => {
    const { tableDeclarations, issues } = await resolveResourceEntries(document, [], {
      validate: true,
      settings: { db: { clickhouse: { cluster } }, integrations: {} },
    });
    return {
      tables: Object.fromEntries(
        tableDeclarations.map(({ key, table, retentionEvaluated }) => [
          key,
          { retention: table.retention, declared: 'retention' in table, retentionEvaluated },
        ]),
      ),
      issues: issues.map(({ kind, pointer, message }) => `${kind} ${pointer}: ${message}`),
    };
  };
  const [local, replicas, other] = await Promise.all([
    resolve(null),
    resolve('replicas'),
    resolve('other'),
  ]);
  expect({
    local,
    replicas: replicas.tables.by_cluster,
    other: other.tables.by_cluster,
  }).toEqual({
    local: {
      tables: {
        authored: { retention, declared: true, retentionEvaluated: false },
        expressed: { retention, declared: true, retentionEvaluated: true },
        none: { retention: undefined, declared: false, retentionEvaluated: true },
        by_cluster: { retention: undefined, declared: false, retentionEvaluated: true },
      },
      issues: [
        'resource_template /resources/text/table/retention: Resource "text": `retention` evaluates to "30d"; it must evaluate to a retention such as `{ "column": "Timestamp", "keep": "30d" }`, or to `null`. Instance type "string" is invalid. Expected "object".',
        'resource_template /resources/partial/table/retention: Resource "partial": `retention` evaluates to {"column":"Timestamp","keep":"30 days"}; it must evaluate to a retention such as `{ "column": "Timestamp", "keep": "30d" }`, or to `null`. /keep: String does not match pattern.',
        'resource_template /resources/unsupported/table/retention: Resource "unsupported": Expression "@expr/timerange" is not allowed in resources. Allowed expressions: @expr/case, @expr/concat, @expr/from_settings, @expr/get, @expr/get_context, @expr/handlebars, @expr/json_parse, @expr/literal, @expr/merge_map, @expr/object, @expr/struct/query, @expr/spread, @expr/use.',
      ],
    },
    replicas: { retention: week, declared: true, retentionEvaluated: true },
    other: { retention, declared: true, retentionEvaluated: true },
  });
});

it.for([{ validate: true }, { validate: false }])(
  'evaluates the `index` of a column entry, and declares no index for `null` (validate: $validate)',
  async ({ validate }) => {
    const literal = (value: unknown) => ({ '@expr/literal': value });
    /** No index when the collector owns the tables, and a bloom filter otherwise. */
    const byOwner = {
      '@expr/case': {
        lookup: {
          from: {
            '@expr/get': {
              from: { '@expr/from_settings': { filter: { keys: ['collect.schema.owner'] } } },
              path: 'value',
            },
          },
          cases: { collector: null },
          default: 'bloom_filter',
        },
      },
    };
    const library = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: {
          expressions: { index: { reference: byOwner } },
          resources: {
            pod: {
              reference: { column: { table: 'logs', expression: 'Pod', index: byOwner } },
            },
          },
        },
      }),
      { path: '@frames/shared.templates.json', cached: testInterning.cached },
    );
    const entry = (index: unknown) => ({
      enabled: true,
      column: { table: 'logs', expression: 'Body', index },
    });
    const document = MergedDocument.fromText(
      resourcesDocumentKind,
      JSON.stringify({
        resources: {
          authored: entry('minmax'),
          expressed: entry(literal('set')),
          none: entry(literal(null)),
          by_owner: entry(byOwner),
          shared: entry({ '@expr/use': `${library.path}#/expr/index` }),
          used: { enabled: true, use: `${library.path}#pod` },
          unknown: entry(literal('btree')),
        },
      }),
      { path: '@frames/logs.resources.json', cached: testInterning.cached },
    );
    const resolve = async (owner: 'noemata' | 'collector' | null) => {
      const { entries, issues } = await resolveResourceEntries(
        document,
        [contextDocument(library.path, library.definition.templates, library)],
        {
          validate,
          settings: {
            db: { clickhouse: { cluster: null } },
            ...(owner === null ? {} : { collect: { schema: { owner } } }),
            integrations: {},
          },
        },
      );
      return {
        columns: Object.fromEntries(entries.map(({ key, resource }) => [key, resource])),
        issues: issues.map(({ kind, pointer }) => `${kind} ${pointer}`),
      };
    };
    const [unset, noemata, collector] = await Promise.all([
      resolve(null),
      resolve('noemata'),
      resolve('collector'),
    ]);
    const indexed = { column: { expression: 'Body', index: 'bloom_filter' } };
    const plain = { column: { expression: 'Body' } };
    const fixed = {
      authored: { column: { expression: 'Body', index: 'minmax' } },
      expressed: { column: { expression: 'Body', index: 'set' } },
      none: plain,
      // Without validation the store uses an evaluated entry as it is.
      ...(validate ? {} : { unknown: { column: { expression: 'Body', index: 'btree' } } }),
    };
    const issues = validate ? ['resource_template /resources/unknown'] : [];
    expect({ unset, noemata, collector }).toEqual({
      unset: {
        columns: {
          ...fixed,
          by_owner: indexed,
          shared: indexed,
          used: { column: { expression: 'Pod', index: 'bloom_filter' } },
        },
        issues,
      },
      noemata: {
        columns: {
          ...fixed,
          by_owner: indexed,
          shared: indexed,
          used: { column: { expression: 'Pod', index: 'bloom_filter' } },
        },
        issues,
      },
      collector: {
        columns: {
          ...fixed,
          by_owner: plain,
          shared: plain,
          used: { column: { expression: 'Pod' } },
        },
        issues,
      },
    });
  },
);
it('evaluates the `enabled` of an entry of every kind, and reports a value that is not a boolean', async () => {
  const literal = (value: unknown) => ({ '@expr/literal': value });
  /** `false` on the cluster `replicas`, and `true` on any other cluster or without one. */
  const offReplicas = {
    '@expr/case': {
      lookup: {
        from: {
          '@expr/get': {
            from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
            path: 'value',
          },
        },
        cases: { replicas: false },
        null: true,
        default: true,
      },
    },
  };
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        expressions: { off_replicas: { reference: offReplicas } },
        resources: { body: { reference: { column: { table: 'logs', expression: 'Body' } } } },
      },
    }),
    { path: '@frames/shared.templates.json', cached: testInterning.cached },
  );
  const column = { table: 'logs', expression: 'Body' };
  const table = { managed: false, columns: { Timestamp: { type: 'DateTime64(9)' } } };
  const document = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        column: { enabled: offReplicas, column },
        use: { enabled: offReplicas, use: `${library.path}#body` },
        inline_view: { enabled: offReplicas, inline_view: { query: { from: 'otel_logs' } } },
        table: { enabled: offReplicas, table },
        template: { enabled: { '@expr/use': `${library.path}#off_replicas` }, table },
        off: { enabled: literal(false), column },
        text: { enabled: literal('yes'), column },
        none: { enabled: literal(null), table },
        unsupported: { enabled: { '@expr/timerange': {} }, column },
        both: { enabled: literal(1), table: { ...table, managed: literal('yes') } },
      },
    }),
    { path: '@frames/logs/tables.resources.json', cached: testInterning.cached },
  );
  const resolve = async (settings: { cluster: string | null } | null) => {
    const { entries, inlineViews, tableDeclarations, issues } = await resolveResourceEntries(
      document,
      [contextDocument(library.path, library.definition.templates, library)],
      {
        validate: true,
        settings: settings === null ? null : { db: { clickhouse: settings }, integrations: {} },
      },
    );
    return {
      enabled: Object.fromEntries(
        [...entries, ...inlineViews, ...tableDeclarations].map(({ key, enabled }) => [
          key,
          enabled,
        ]),
      ),
      issues: issues.map(({ kind, pointer, message }) => `${kind} ${pointer}: ${message}`),
    };
  };
  const [local, replicas, unpublished] = await Promise.all([
    resolve({ cluster: null }),
    resolve({ cluster: 'replicas' }),
    resolve(null),
  ]);
  expect({ local, replicas: replicas.enabled, unpublished: unpublished.enabled }).toEqual({
    local: {
      enabled: {
        column: true,
        use: true,
        inline_view: true,
        table: true,
        template: true,
        off: false,
      },
      issues: [
        'resource_template /resources/text/enabled: Resource "text": `enabled` evaluates to "yes"; it must evaluate to `true` or `false`.',
        'resource_template /resources/none/enabled: Resource "none": `enabled` evaluates to null; it must evaluate to `true` or `false`.',
        'resource_template /resources/unsupported/enabled: Resource "unsupported": Expression "@expr/timerange" is not allowed in resources. Allowed expressions: @expr/case, @expr/concat, @expr/from_settings, @expr/get, @expr/get_context, @expr/handlebars, @expr/json_parse, @expr/literal, @expr/merge_map, @expr/object, @expr/struct/query, @expr/spread, @expr/use.',
        'resource_template /resources/both/enabled: Resource "both": `enabled` evaluates to 1; it must evaluate to `true` or `false`.',
        'resource_template /resources/both/table/managed: Resource "both": `managed` evaluates to "yes"; it must evaluate to `true` or `false`.',
      ],
    },
    replicas: {
      column: false,
      use: false,
      inline_view: false,
      table: false,
      template: false,
      off: false,
    },
    // Without a settings file, an `enabled` that reads the settings does not evaluate.
    unpublished: { off: false },
  });
});

it('resolves each use against the node of its template and reports templates that do not resolve', async () => {
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        resources: {
          indexed: {
            partial: {
              parameters: {
                type: 'object',
                properties: { column: { type: 'string' } },
                required: ['column'],
              },
              template: {
                column: {
                  table: 'logs',
                  expression: { '@expr/get': 'column' },
                  index: 'bloom_filter',
                },
              },
            },
          },
          untyped: { reference: { column: { table: 'logs' } } },
          no_body: {},
        },
      },
    }),
    { path: '@frames/shared.templates.json', cached: testInterning.cached },
  );
  const document = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        service: {
          enabled: true,
          use: { ref: `${library.path}#indexed`, params: { column: 'ServiceName' } },
        },
        host: {
          enabled: false,
          use: { ref: `${library.path}#indexed`, params: { column: 'HostName' }, async: true },
        },
        body: { enabled: true, use: '#body' },
        shorthand: { enabled: true, use: `${library.path}#indexed` },
        untyped: { enabled: true, use: `${library.path}#untyped` },
        no_body: { enabled: true, use: `${library.path}#no_body` },
        absent: { enabled: true, use: `${library.path}#absent` },
      },
      templates: {
        resources: { body: { reference: { column: { table: 'logs', expression: 'Body' } } } },
      },
    }),
    { path: '@frames/logs.resources.json', cached: testInterning.cached },
  );
  const { entries, issues } = await resolveResourceEntries(
    document,
    [contextDocument(library.path, library.definition.templates, library)],
    { validate: true, settings: null },
  );
  expect({
    entries: entries.map(({ key, enabled, async, resource }) => ({
      key,
      enabled,
      async,
      resource,
    })),
    issues: issues.map(({ pointer, message }) => `${pointer}: ${message}`),
  }).toEqual({
    entries: [
      {
        key: 'service',
        enabled: true,
        async: false,
        resource: { column: { expression: 'ServiceName', index: 'bloom_filter' } },
      },
      {
        key: 'host',
        enabled: false,
        async: true,
        resource: { column: { expression: 'HostName', index: 'bloom_filter' } },
      },
      { key: 'body', enabled: true, async: false, resource: { column: { expression: 'Body' } } },
    ],
    issues: [
      '/resources/shorthand/use: Resource "shorthand": Resource template "@frames/shared.templates.json#/resource/indexed" accepts parameters; use the object form { ref, params }.',
      '/resources/untyped/use: Resource "untyped": Resource template "@frames/shared.templates.json#/resource/untyped" is invalid in "@frames/shared.templates.json".',
      '/resources/no_body/use: Resource "no_body": Resource template "@frames/shared.templates.json#/resource/no_body" is invalid in "@frames/shared.templates.json".',
      '/resources/absent/use: Resource "absent": No resource template "@frames/shared.templates.json#/resource/absent".',
    ],
  });
});

describe('parseTemplateRef for resources', () => {
  it('parses short and fully qualified template references', () => {
    expect([
      parseTemplateRef('@frames/a.templates.json#red', 'resource'),
      parseTemplateRef('@frames/a.templates.json#/resource/red', 'resource'),
    ]).toEqual([
      {
        ref: '@frames/a.templates.json#/resource/red',
        fileId: '@frames/a.templates.json',
        name: 'red',
      },
      {
        ref: '@frames/a.templates.json#/resource/red',
        fileId: '@frames/a.templates.json',
        name: 'red',
      },
    ]);
  });

  it('rejects template references without a file path or name', () => {
    expect(() => parseTemplateRef('#/resource/red', 'resource')).toThrow(
      'Invalid resource template ref',
    );
    expect(() => parseTemplateRef('@frames/a.templates.json#/resource/', 'resource')).toThrow(
      'Invalid resource template ref',
    );
  });
});
