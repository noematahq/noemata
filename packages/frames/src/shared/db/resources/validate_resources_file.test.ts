import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { resourcesFileDefinitionOverrideSchema } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { FrameValidationError } from '../../store/frame_store_errors.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { resourcesDocumentKind } from './resources_document_kind.ts';
import { validateResourcesFile } from './validate_resources_file.ts';

const PATH = '@frames/acceleration/otel.resources.json';

function issuesFor(value: unknown): { pointer: string; message: string }[] {
  const document = MergedDocument.fromText(resourcesDocumentKind, JSON.stringify(value, null, 2), {
    path: PATH,
    cached: testInterning.cached,
  });
  try {
    validateResourcesFile(document, PATH);
  } catch (error) {
    if (FrameValidationError.is(error)) {
      return error.issues.map(({ pointer, message }) => ({ pointer, message }));
    }
    throw error;
  }
  return [];
}

/** The issues of `value` as `pointer: message` lines. */
function linesFor(value: unknown): string[] {
  return issuesFor(value).map(({ pointer, message }) => `${pointer}: ${message}`);
}

const LOGS = 'logs';

describe('validateResourcesFile', () => {
  it('accepts one resource of each kind', () => {
    expect(
      issuesFor({
        resources: {
          pod_name: {
            enabled: true,
            column: {
              table: LOGS,
              expression: "ResourceAttributes['k8s.pod.name']",
              index: 'bloom_filter',
            },
          },
          started: {
            enabled: true,
            column: { table: LOGS, expression: 'toStartOfHour(Timestamp)', type: 'DateTime' },
          },
          by_pod: {
            enabled: true,
            projection: { table: LOGS, async: true, order_by: ['pod_name', 'Timestamp'] },
          },
          by_pod_narrow: {
            enabled: true,
            projection: { table: LOGS, order_by: ['pod_name'], columns: ['Timestamp', 'Body'] },
          },
          by_service: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['ServiceName'],
              measures: ['Requests'],
              variants: { '1m': { grain: '1m' }, '1h': { grain: '1h', retention: '400d' } },
            },
          },
        },
      }),
    ).toEqual([]);
  });

  it('rejects entries that are not one resource over a table', () => {
    expect(
      issuesFor({
        resources: {
          no_kind: { enabled: true },
          no_enabled: { column: { table: LOGS, expression: 'Body' } },
          table_outside: { enabled: true, table: LOGS, column: { expression: 'Body' } },
          table_beside: { enabled: true, table: LOGS, column: { table: LOGS, expression: 'Body' } },
          two_kinds: {
            enabled: true,
            column: { table: LOGS, expression: 'Body' },
            projection: { table: LOGS, order_by: ['Body'] },
          },
          no_table: { enabled: true, column: { expression: 'Body' } },
          route_table: {
            enabled: true,
            column: { table: '@opentelemetry/views/logs#logs', expression: 'Body' },
          },
          bad_kind: { enabled: true, column: { table: LOGS, expression: 'Body', index: 'hash' } },
          empty_order: { enabled: true, projection: { table: LOGS, order_by: [] } },
          bad_grain: {
            enabled: true,
            rollup: {
              from: LOGS,
              dimensions: [],
              measures: ['Count'],
              variants: { '1m': { grain: '1 minute' } },
            },
          },
          no_variants: {
            enabled: true,
            rollup: { from: LOGS, dimensions: [], measures: ['Count'], variants: {} },
          },
          bad_variant_key: {
            enabled: true,
            rollup: {
              from: LOGS,
              dimensions: [],
              measures: ['Count'],
              variants: { 'one minute': { grain: '1m' } },
            },
          },
          rollup_table: {
            enabled: true,
            rollup: {
              table: LOGS,
              dimensions: [],
              measures: ['Count'],
              variants: { '1m': { grain: '1m' } },
            },
          },
          'bad name': { enabled: true, column: { table: LOGS, expression: 'Body' } },
        },
      }),
    ).toMatchSnapshot();
  });

  it('accepts a boolean or a resource expression in `enabled`, and a boolean in an override', () => {
    const column = { table: LOGS, expression: 'Body' };
    const fromSettings = {
      '@expr/get': {
        from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
        path: 'value',
      },
    };
    const override = createValidatorFromSchema(resourcesFileDefinitionOverrideSchema);
    expect({
      file: linesFor({
        resources: {
          literal: { enabled: false, column },
          expressed: { enabled: fromSettings, column },
          used: { enabled: { '@expr/use': './shared.templates.json#on' }, column },
          text: { enabled: 'yes', column },
          from_time: { enabled: { '@expr/timerange': {} }, column },
        },
      }),
      override: Object.fromEntries(
        Object.entries({ literal: false, expressed: fromSettings }).map(([name, enabled]) => [
          name,
          override.validate({ resources: { body: { enabled } } }).valid,
        ]),
      ),
    }).toEqual({
      file: [
        '/resources/text/enabled: Instance type "string" is invalid. Expected "boolean".',
        '/resources/from_time/enabled/@expr~1timerange: Instance does not match any of ["@expr/literal","@expr/handlebars","@expr/get_context","@expr/get","@expr/object","@expr/spread","@expr/case","@expr/struct/query","@expr/from_settings","@expr/use","@expr/merge_map","@expr/json_parse","@expr/concat"].',
      ],
      override: { literal: true, expressed: false },
    });
  });

  it('accepts table entries', () => {
    expect(
      issuesFor({
        resources: {
          otel_logs: {
            enabled: true,
            table: { managed: false, columns: { Timestamp: { type: 'DateTime64(9)' } } },
          },
          events: {
            enabled: false,
            table: {
              name: 'events_v2',
              database: 'analytics',
              managed: { '@expr/literal': true },
              columns: {
                Timestamp: {
                  type: 'DateTime64(9)',
                  comment: 'When the event happened.',
                  codec: 'Delta(8), ZSTD(1)',
                },
                Day: { type: 'Date', default: 'toDate(Timestamp)' },
                'Events.Name': { type: 'Array(LowCardinality(String))' },
                Version: { type: 'UInt64' },
                Deleted: { type: 'UInt8' },
              },
              engine: { replacing_merge_tree: { version: 'Version', is_deleted: 'Deleted' } },
              order_by: ['toStartOfHour(Timestamp)', 'Timestamp'],
              partition_by: 'toDate(Timestamp)',
              retention: { column: 'Timestamp', keep: '7d' },
              indexes: {
                idx_day: { expression: 'Day', type: 'minmax' },
                idx_version: { expression: 'Version', type: 'set(100)', granularity: 4 },
              },
              settings: { index_granularity: 8192, storage_policy: 'default' },
            },
          },
          plain: {
            enabled: true,
            table: {
              managed: true,
              columns: { Id: { type: 'UInt64' } },
              engine: { merge_tree: {} },
              order_by: ['Id'],
            },
          },
          kept: {
            enabled: true,
            table: {
              managed: false,
              columns: { Timestamp: { type: 'DateTime64(9)' } },
              retention: {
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
                    null: null,
                    default: { column: 'Timestamp', keep: '30d' },
                  },
                },
              },
            },
          },
        },
      }),
    ).toEqual([]);
  });

  it('rejects table entries with missing, unknown, and malformed fields', () => {
    const columns = { Id: { type: 'UInt64' } };
    expect(
      linesFor({
        resources: {
          no_managed: { enabled: true, table: { columns } },
          no_columns: { enabled: true, table: { managed: false } },
          empty_columns: { enabled: true, table: { managed: false, columns: {} } },
          no_type: { enabled: true, table: { managed: false, columns: { Id: {} } } },
          column_ttl: {
            enabled: true,
            table: { managed: false, columns: { Id: { type: 'UInt64', ttl: 'Id + 1' } } },
          },
          empty_codec: {
            enabled: true,
            table: { managed: false, columns: { Id: { type: 'UInt64', codec: '' } } },
          },
          index_name: {
            enabled: true,
            table: {
              managed: false,
              columns,
              indexes: { 'idx-id': { expression: 'Id', type: 'minmax' } },
            },
          },
          index_fields: {
            enabled: true,
            table: {
              managed: false,
              columns,
              indexes: {
                no_type: { expression: 'Id' },
                half: { expression: 'Id', type: 'minmax', granularity: 1.5 },
                zero: { expression: 'Id', type: 'minmax', granularity: 0 },
                kind: { expression: 'Id', type: 'minmax', kind: 'set' },
              },
            },
          },
          settings: {
            enabled: true,
            table: {
              managed: false,
              columns,
              settings: { ttl_only_drop_parts: true, 'index granularity': 8192 },
            },
          },
          dashed_name: { enabled: true, table: { name: 'otel-logs', managed: false, columns } },
          bad_database: { enabled: true, table: { database: 'my db', managed: false, columns } },
          expressible_name: {
            enabled: true,
            table: { name: { '@expr/literal': 'logs' }, managed: false, columns },
          },
          managed_text: { enabled: true, table: { managed: 'yes', columns } },
          two_engines: {
            enabled: true,
            table: {
              managed: false,
              columns,
              engine: { merge_tree: {}, replacing_merge_tree: {} },
            },
          },
          engine_option: {
            enabled: true,
            table: { managed: false, columns, engine: { merge_tree: { partition_by: 'Id' } } },
          },
          empty_order: { enabled: true, table: { managed: false, columns, order_by: [] } },
          bad_keep: {
            enabled: true,
            table: { managed: false, columns, retention: { column: 'Id', keep: '7 days' } },
          },
          null_retention: { enabled: true, table: { managed: false, columns, retention: null } },
          expressible_keep: {
            enabled: true,
            table: {
              managed: false,
              columns,
              retention: { column: 'Id', keep: { '@expr/literal': '7d' } },
            },
          },
          retention_from_time: {
            enabled: true,
            table: { managed: false, columns, retention: { '@expr/timerange': {} } },
          },
          async: { enabled: true, table: { managed: false, columns, async: true } },
          ttl: { enabled: true, table: { managed: false, columns, ttl: 'Id + 1' } },
        },
      }),
    ).toEqual([
      '/resources/no_managed/table: Instance does not have required property "managed".',
      '/resources/no_columns/table: Instance does not have required property "columns".',
      '/resources/empty_columns/table/columns: Instance does not have at least 1 properties.',
      '/resources/no_type/table/columns/Id: Instance does not have required property "type".',
      '/resources/column_ttl/table/columns/Id: Unexpected property "ttl"',
      '/resources/empty_codec/table/columns/Id/codec: String is too short (0 < 1).',
      '/resources/index_name/table/indexes/idx-id: String does not match pattern.',
      '/resources/index_fields/table/indexes/no_type: Instance does not have required property "type".',
      '/resources/index_fields/table/indexes/half/granularity: 1.5 is not a multiple of 1.',
      '/resources/index_fields/table/indexes/zero/granularity: 0 is less than 1.',
      '/resources/index_fields/table/indexes/kind: Unexpected property "kind"',
      '/resources/settings/table/settings/index%20granularity: String does not match pattern.',
      '/resources/settings/table/settings/ttl_only_drop_parts: No matching shape; expected a number or string.',
      '/resources/dashed_name/table/name: String does not match pattern.',
      '/resources/expressible_name/table/name: Instance type "object" is invalid. Expected "string".',
      '/resources/bad_database/table/database: String does not match pattern.',
      '/resources/managed_text/table/managed: Instance type "string" is invalid. Expected "boolean".',
      '/resources/two_engines/table/engine: Instance has more than 1 properties.',
      '/resources/two_engines/table/engine: Unexpected property "replacing_merge_tree"',
      '/resources/engine_option/table/engine/merge_tree: Unexpected property "partition_by"',
      '/resources/two_engines/table/engine: Unexpected property "merge_tree"',
      '/resources/empty_order/table/order_by: Array has too few items (0 < 1).',
      '/resources/bad_keep/table/retention/keep: String does not match pattern.',
      '/resources/expressible_keep/table/retention/keep: Instance type "object" is invalid. Expected "string".',
      '/resources/null_retention/table/retention: Instance type "null" is invalid. Expected "object".',
      '/resources/retention_from_time/table/retention/@expr~1timerange: Instance does not match any of ["@expr/literal","@expr/handlebars","@expr/get_context","@expr/get","@expr/object","@expr/spread","@expr/case","@expr/struct/query","@expr/from_settings","@expr/use","@expr/merge_map","@expr/json_parse","@expr/concat"].',
      '/resources/async/table: Unexpected property "async"',
      '/resources/ttl/table: Unexpected property "ttl"',
    ]);
  });

  it('rejects a resource template whose body is a table entry', () => {
    expect(
      linesFor({
        resources: {},
        templates: {
          resources: {
            logs: { reference: { table: { managed: false, columns: { Id: { type: 'UInt64' } } } } },
          },
        },
      }),
    ).toEqual([
      '/templates/resources/logs/reference: Unexpected property "table"',
      '/templates/resources/logs/reference: No matching shape; expected an object with "column" or an object with "projection" or an object with "rollup".',
    ]);
  });

  it('rejects a file without resources and unknown top-level keys', () => {
    expect(issuesFor({ resource: {} })).toMatchSnapshot();
  });
});

describe('a resources document', () => {
  it('reports keys the source declares twice', () => {
    const text = `{"resources": {"a": {"enabled": true, "column": {"table": "${LOGS}", "expression": "Body"}}, "a": {"enabled": true, "column": {"table": "${LOGS}", "expression": "Body"}}}}`;
    expect([
      ...MergedDocument.fromText(resourcesDocumentKind, text, {
        path: PATH,
        cached: testInterning.cached,
      }).duplicateNames,
    ]).toEqual(['a']);
  });
});
